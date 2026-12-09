import { FormEvent, useEffect, useRef, useState } from 'react';

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

interface ShoppingBarcodeModalProps {
  open: boolean;
  loading?: boolean;
  onClose: () => void;
  onDetected: (ean: string) => void;
}

export function ShoppingBarcodeModal({
  open,
  loading = false,
  onClose,
  onDetected,
}: ShoppingBarcodeModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const detectedRef = useRef(false);
  const [manualEan, setManualEan] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [detectorSupported, setDetectorSupported] = useState(true);

  useEffect(() => {
    if (!open) return;
    detectedRef.current = false;
    setManualEan('');
    setCameraError('');

    const DetectorCtor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
    if (!DetectorCtor || !navigator.mediaDevices?.getUserMedia) {
      setDetectorSupported(false);
      return;
    }

    setDetectorSupported(true);
    let active = true;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    const detector = new DetectorCtor({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
    });

    const stopStream = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
        stream = null;
      }
    };

    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      .then((mediaStream) => {
        if (!active) {
          mediaStream.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = mediaStream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = mediaStream;
          void video.play().catch(() => {});
        }

        timer = window.setInterval(() => {
          if (!active || detectedRef.current || !videoRef.current || videoRef.current.readyState < 2) {
            return;
          }
          detector
            .detect(videoRef.current)
            .then((barcodes) => {
              if (!active || detectedRef.current) return;
              const code = barcodes
                .map((b) => String(b.rawValue || '').replace(/\D/g, ''))
                .find((val) => val.length >= 8 && val.length <= 14);
              if (code) {
                detectedRef.current = true;
                stopStream();
                onDetected(code);
              }
            })
            .catch(() => {
              // ignora frames sem código
            });
        }, 280);
      })
      .catch(() => {
        if (active) {
          setCameraError('Não foi possível abrir a câmera. Digite o código de barras abaixo.');
        }
      });

    return () => {
      active = false;
      stopStream();
    };
  }, [open, onDetected]);

  if (!open) return null;

  const handleManualSubmit = (event: FormEvent) => {
    event.preventDefault();
    const digits = manualEan.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 14) return;
    onDetected(digits);
  };

  return (
    <div className="shopping-barcode-backdrop" role="dialog" aria-modal="true" aria-label="Ler código de barras" onClick={onClose}>
      <div className="shopping-barcode-modal" onClick={(e) => e.stopPropagation()}>
        <div className="shopping-barcode-head">
          <h3>Ler código de barras (EAN)</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar leitor">
            ✕
          </button>
        </div>

        {detectorSupported && !cameraError ? (
          <div className="shopping-barcode-viewport">
            <video ref={videoRef} playsInline muted className="shopping-barcode-video" />
            <div className="shopping-barcode-guide" aria-hidden="true" />
          </div>
        ) : (
          <p className="shopping-barcode-hint">
            {cameraError || 'Leitura automática pela câmera indisponível neste navegador. Digite os números do código de barras abaixo.'}
          </p>
        )}

        <form className="shopping-barcode-manual" onSubmit={handleManualSubmit}>
          <input
            type="text"
            inputMode="numeric"
            placeholder="Ou digite o código (ex.: 7891000...)"
            value={manualEan}
            onChange={(e) => setManualEan(e.target.value.replace(/[^\d]/g, '').slice(0, 14))}
            disabled={loading}
          />
          <button
            type="submit"
            className="btn"
            disabled={loading || manualEan.replace(/\D/g, '').length < 8}
          >
            {loading ? 'Buscando...' : 'Buscar'}
          </button>
        </form>
      </div>
    </div>
  );
}

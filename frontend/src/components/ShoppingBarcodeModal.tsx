import { FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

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

  useEffect(() => {
    if (!open) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    detectedRef.current = false;
    setManualEan('');
    setCameraError('');

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Acesso à câmera indisponível neste navegador (verifique se está em HTTPS).');
      return;
    }

    let active = true;
    let controls: IScannerControls | null = null;

    const hints = new Map();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
      BarcodeFormat.CODE_128,
    ]);
    hints.set(DecodeHintType.TRY_HARDER, true);

    const reader = new BrowserMultiFormatReader(hints, {
      delayBetweenScanAttempts: 180,
      delayBetweenScanSuccess: 500,
    });

    const videoEl = videoRef.current;
    if (!videoEl) return;

    reader
      .decodeFromConstraints(
        {
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        },
        videoEl,
        (result) => {
          if (!active || detectedRef.current || !result) return;
          const digits = String(result.getText() || '').replace(/\D/g, '');
          if (digits.length >= 8 && digits.length <= 14) {
            detectedRef.current = true;
            controls?.stop();
            onDetected(digits);
          }
        }
      )
      .then((scannerControls) => {
        if (!active) {
          scannerControls.stop();
          return;
        }
        controls = scannerControls;
      })
      .catch(() => {
        if (active) {
          setCameraError('Não foi possível abrir a câmera. Verifique a permissão ou digite o código abaixo.');
        }
      });

    return () => {
      active = false;
      controls?.stop();
    };
  }, [open, onDetected]);

  if (!open) return null;

  const handleManualSubmit = (event: FormEvent) => {
    event.preventDefault();
    const digits = manualEan.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 14) return;
    onDetected(digits);
  };

  return createPortal(
    <div className="shopping-barcode-backdrop" role="dialog" aria-modal="true" aria-label="Ler código de barras" onClick={onClose}>
      <div className="shopping-barcode-modal" onClick={(e) => e.stopPropagation()}>
        <div className="shopping-barcode-head">
          <h3>Ler código de barras (EAN)</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar leitor">
            ✕
          </button>
        </div>

        {!cameraError ? (
          <div className="shopping-barcode-viewport">
            <video ref={videoRef} playsInline muted autoPlay className="shopping-barcode-video" />
            <div className="shopping-barcode-guide" aria-hidden="true" />
          </div>
        ) : (
          <p className="shopping-barcode-hint">{cameraError}</p>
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
    </div>,
    document.body
  );
}

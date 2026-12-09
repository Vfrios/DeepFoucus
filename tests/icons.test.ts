import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getItemEmoji } from '../backend/src/lib/icons';
import {
  extractCloudinaryCloudName,
  findBestPhotoMatch,
  toCloudinaryThumbUrl,
  type ShoppingPhotoDoc,
} from '../backend/src/lib/shoppingPhotos';

test('prefers custom Brazilian grocery emojis and normalizes accents and plurals', () => {
  assert.equal(getItemEmoji('Papel Higiênico'), '🧻');
  assert.equal(getItemEmoji('Papel Higiênico Carinho 12 Rolos'), '🧻');
  assert.equal(getItemEmoji('ARROZ'), '🍚');
  assert.equal(getItemEmoji('feijões'), '🫘');
  assert.equal(getItemEmoji('frangos'), '🍗');
  assert.equal(getItemEmoji('papel higienicos'), '🧻');
  assert.equal(getItemEmoji('Farinha de Trigo BH Especial 1kg'), '🌾');
  assert.equal(getItemEmoji('Mortadela BH Bologna 180g'), '🥓');
  assert.equal(getItemEmoji('Água Mineral Crystal Com Gás 500ml'), '💧');
});

test('looks up exact emoji dictionary words and never returns country flags for prepositions', () => {
  assert.equal(getItemEmoji('apple'), '🍎');
  assert.equal(getItemEmoji('produto de teste'), '📦');
  assert.equal(getItemEmoji('produto sem correspondencia'), '📦');
  assert.equal(getItemEmoji(''), '📦');
});

test('matches product photo references across packaging/brand variations and builds 150px thumb URL', () => {
  const photos: ShoppingPhotoDoc[] = [
    {
      canonicalKey: 'creme leite',
      title: 'Creme de Leite',
      tokens: ['creme', 'leite'],
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v12345/itens_mercado/creme.webp',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      canonicalKey: 'leite',
      title: 'Leite',
      tokens: ['leite'],
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v12345/itens_mercado/leite.webp',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  const m1 = findBestPhotoMatch('Caixa de Creme de Leite', photos);
  assert.ok(m1);
  assert.equal(m1.photo.canonicalKey, 'creme leite');
  assert.equal(
    m1.thumbUrl,
    'https://res.cloudinary.com/demo/image/upload/w_150,h_150,c_fill,q_auto,f_auto/v12345/itens_mercado/creme.webp'
  );

  const m2 = findBestPhotoMatch('Creme de Leite BH 200g', photos);
  assert.ok(m2);
  assert.equal(m2.photo.canonicalKey, 'creme leite');

  const m3 = findBestPhotoMatch('Leite Integral 1L', photos);
  assert.ok(m3);
  assert.equal(m3.photo.canonicalKey, 'leite');

  const m4 = findBestPhotoMatch('Caixa de Leite', photos);
  assert.ok(m4);
  assert.equal(m4.photo.canonicalKey, 'leite');

  // Mesmo quando só existe foto de "Leite", NÃO deve herdar para Creme de Leite / Leite Condensado / Doce de Leite
  const onlyLeite = [photos[1]];
  assert.equal(findBestPhotoMatch('Creme de Leite', onlyLeite), null);
  assert.equal(findBestPhotoMatch('Caixa de Creme de Leite', onlyLeite), null);
  assert.equal(findBestPhotoMatch('Leite Condensado', onlyLeite), null);
  assert.equal(findBestPhotoMatch('Doce de Leite', onlyLeite), null);
  assert.equal(findBestPhotoMatch('Caixa de Leite', onlyLeite)?.photo.canonicalKey, 'leite');

  // E quando só existe foto de "Creme de Leite", NÃO deve herdar para "Leite" ou "Caixa de Leite"
  const onlyCreme = [photos[0]];
  assert.equal(findBestPhotoMatch('Leite', onlyCreme), null);
  assert.equal(findBestPhotoMatch('Caixa de Leite', onlyCreme), null);

  assert.equal(
    toCloudinaryThumbUrl('https://res.cloudinary.com/demo/image/upload/v1/a.jpg', 150),
    'https://res.cloudinary.com/demo/image/upload/w_150,h_150,c_fill,q_auto,f_auto/v1/a.jpg'
  );
  assert.equal(extractCloudinaryCloudName('cloudinary://12345:secret@meu_cloud'), 'meu_cloud');
  assert.equal(extractCloudinaryCloudName('meu_cloud'), 'meu_cloud');
});


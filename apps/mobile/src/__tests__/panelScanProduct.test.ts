import { scanProductIdFromPath } from '../panel/model';

const id = '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6';

it.each([
  `/vendor/products/${id}`, `/vendor/products/${id}/`, `/vendor/products/${id}/model`, `/vendor/products/${id}/edit`,
  `/vendor/products/${id}/reviews?page=2#top`, `/vendor/products/${id.toUpperCase()}`, `https://web.example/vendor/products/${id}/model`,
])('finds the product in %s', (path) => {
  expect(scanProductIdFromPath(path)).toBe(id);
});

it.each([
  '/vendor', '/vendor/products', '/vendor/products/', '/vendor/products/new', '/vendor/products/new/model', '/vendor/products/123',
  `/vendor/products/${id}x`, `/vendor/products/${id.slice(1)}`, `/vendor/campaigns/${id}`, `/vendor/reviews/${id}`, `/admin/products/${id}`,
  `/products/${id}`, `/vendor/products//${id}`, `/vendor/products/${id}/../x`, `/vendor/x/products/${id}`, '',
])('finds nothing in %p', (path) => {
  expect(scanProductIdFromPath(path)).toBeNull();
});

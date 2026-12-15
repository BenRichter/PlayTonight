// Preview image URLs. Loaded by the browser straight from the CDNs (no API calls, no keys).
import type { PreviewImage } from '../core/types';

/**
 * Small Steam store capsule first (231×87, low-res is fine for a preview), then the larger
 * header as a fallback for apps without a capsule, then the IGDB cover when known.
 */
export function previewImages(appId: number, coverImageId: string | null): PreviewImage[] {
  const steam = `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}`;
  const out: PreviewImage[] = [
    { url: `${steam}/capsule_231x87.jpg`, kind: 'capsule' },
    { url: `${steam}/header.jpg`, kind: 'capsule' },
  ];
  if (coverImageId) {
    out.push({ url: `https://images.igdb.com/igdb/image/upload/t_cover_small/${coverImageId}.jpg`, kind: 'cover' });
  }
  return out;
}

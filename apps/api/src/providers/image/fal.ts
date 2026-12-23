import sharp from 'sharp';
import type { GeneratedImage, ImageProvider, ImageRequest } from './image.js';

const MAX_BYTES = 20 * 1024 * 1024;

export class FalImage implements ImageProvider {
  readonly name = 'fal';

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async generate({ prompt, width, height }: ImageRequest): Promise<GeneratedImage> {
    const response = await this.fetcher(`https://fal.run/${this.model}`, {
      method: 'POST',
      signal: AbortSignal.timeout(90_000),
      headers: { Authorization: `Key ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, image_size: { width, height }, num_images: 1 }),
    });
    if (!response.ok) throw new Error(`Image provider answered ${response.status}`);
    const json = (await response.json()) as { images?: { url?: string }[] };
    const url = json.images?.[0]?.url;
    if (!url?.startsWith('https://')) throw new Error('Image provider returned no image');
    const download = await this.fetcher(url, { signal: AbortSignal.timeout(30_000) });
    if (!download.ok) throw new Error(`Image download failed with ${download.status}`);
    const bytes = Buffer.from(await download.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw new Error('Generated image is too large');
    // Re-encoding drops metadata and anything that is not a raster picture.
    const { data, info } = await sharp(bytes).png().toBuffer({ resolveWithObject: true });
    return { data, mimeType: 'image/png', width: info.width, height: info.height };
  }
}

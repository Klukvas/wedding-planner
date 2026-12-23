export interface ImageRequest {
  prompt: string;
  width: number;
  height: number;
}

export interface GeneratedImage {
  data: Buffer;
  mimeType: 'image/png';
  width: number;
  height: number;
}

export interface ImageProvider {
  readonly name: string;
  generate(request: ImageRequest): Promise<GeneratedImage>;
}

export const IMAGE = Symbol('IMAGE');

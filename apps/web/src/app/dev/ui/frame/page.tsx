import { getBrand } from '@wp/config/brand';
import { FrameDemo } from '@/components/dev/frame-demo';

export default function FramePage() {
  return <FrameDemo brandName={getBrand().name} />;
}

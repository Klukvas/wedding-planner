import { Sprig } from '@/components/botanical/olive-branch';
import { EmptyState } from '@/components/ui/empty-state';

/** A section the person was not given; the menu already hides it, a typed address lands here. */
export function NoAccess({ title, description }: { title: string; description: string }) {
  return <EmptyState level={1} ornament={<Sprig />} title={title} description={description} />;
}

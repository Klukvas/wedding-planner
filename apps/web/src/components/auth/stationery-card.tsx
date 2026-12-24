import { OliveBranch } from '@/components/botanical/olive-branch';
import { Sprig } from '@/components/botanical/sprig';

/** A printed card carrying the brand beside the sign-in forms. Decoration and one real line. */
export function StationeryCard({ name, tagline }: { name: string; tagline: string }) {
  return (
    <div className="paper relative flex aspect-[5/7] w-full max-w-100 flex-col items-center justify-between px-10 py-12 text-center shadow-lift">
      <div aria-hidden="true" className="absolute inset-3 border border-line-strong">
        <div className="absolute inset-0.75 border border-line" />
      </div>
      <OliveBranch width={600} height={220} className="relative -mt-1 text-text-secondary" />
      <div className="relative">
        <p className="mb-5 text-caption tracking-[0.22em] text-text-muted uppercase">{name}</p>
        <p className="mx-auto max-w-80 font-display text-display-m text-balance">{tagline}</p>
      </div>
      <Sprig className="relative" />
    </div>
  );
}

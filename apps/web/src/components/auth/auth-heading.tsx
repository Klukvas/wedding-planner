import type { ReactNode, Ref } from 'react';

export function AuthHeading({
  title,
  lead,
  ref,
}: {
  title: ReactNode;
  lead?: ReactNode;
  ref?: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="mb-6">
      <h1 ref={ref} tabIndex={-1} className="font-display text-display-l outline-none">
        {title}
      </h1>
      {lead ? (
        <p className="mt-2 text-body-touch wrap-anywhere text-text-secondary">{lead}</p>
      ) : null}
    </div>
  );
}

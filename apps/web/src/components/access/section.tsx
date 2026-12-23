import { useId, type ReactNode } from 'react';

/** A titled part of a settings page, divided by a rule rather than boxed. */
export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="grid gap-4 border-t border-line-strong py-6 first:border-t-0 first:pt-0 lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-10"
    >
      <div>
        <h2 id={id} className="font-display text-display-s">
          {title}
        </h2>
        {description ? <p className="mt-1 text-small text-text-muted">{description}</p> : null}
      </div>
      <div className="grid max-w-xl min-w-0 content-start gap-5">{children}</div>
    </section>
  );
}

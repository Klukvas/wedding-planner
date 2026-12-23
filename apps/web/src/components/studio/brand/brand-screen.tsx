'use client';

import { useQuery } from '@tanstack/react-query';
import { checkAccent, HEX_COLOR } from '@wp/core/brand/color';
import { subdomainProblem } from '@wp/core/brand/subdomain';
import {
  LOGO_MAX_BYTES,
  type StudioBrandDto,
  type SubdomainAvailabilityDto,
} from '@wp/core/contracts/studio';
import { Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { StudioPlanLink } from '@/components/billing/studio-plan-link';
import { useProblemText } from '@/components/access/problem-text';
import { Section } from '@/components/access/section';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, FieldError } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useUnsavedChanges } from '@/lib/unsaved';
import { AccentField } from './accent-field';
import { BrandPreview } from './preview';
import { previewBrand } from './preview-brand';

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export function BrandScreen({
  studioId,
  studioName,
  initial,
  owner,
  writable,
  product,
}: {
  studioId: string;
  studioName: string;
  initial: StudioBrandDto;
  owner: boolean;
  writable: boolean;
  product: string;
}) {
  const t = useTranslations('studio.brand');
  const common = useTranslations('common');
  const router = useRouter();
  const toast = useToast();
  const problem = useProblemText();
  const [brand, setBrand] = useState(initial);
  const [accent, setAccent] = useState(initial.accentColor ?? '');
  const [subdomain, setSubdomain] = useState(initial.subdomain ?? '');
  const [file, setFile] = useState<{ file: File; url: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  const [busy, setBusy] = useState<'logo' | 'look' | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pickButton = useRef<HTMLButtonElement>(null);
  // The buttons that save or remove a logo go away with what they acted on.
  const keepFocus = () =>
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) pickButton.current?.focus();
    });
  const path = `/studios/${studioId}/brand`;

  const editable = owner && writable && brand.available;
  const hex = accent.trim().toLowerCase();
  const accentOk = !hex || (HEX_COLOR.test(hex) && checkAccent(hex).passes);
  const name = subdomain.trim().toLowerCase();
  const nameProblem = name ? subdomainProblem(name, [product]) : null;
  const dirty =
    hex !== (brand.accentColor ?? '') || name !== (brand.subdomain ?? '') || file !== null;
  useUnsavedChanges(editable && dirty);

  const [asked, setAsked] = useState(name);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(name), 350);
    return () => clearTimeout(timer);
  }, [name]);
  const lookup = useQuery({
    queryKey: ['studio', studioId, 'subdomain', asked],
    queryFn: ({ signal }) =>
      api<SubdomainAvailabilityDto>(`${path}/availability?subdomain=${encodeURIComponent(asked)}`, {
        signal,
      }),
    // Somebody else may take it between two looks.
    staleTime: 0,
    enabled: editable && asked !== '' && asked !== brand.subdomain && !subdomainProblem(asked),
    retry: false,
  });
  const settled = asked === name && name !== '' && !nameProblem && name !== brand.subdomain;
  const answer = settled ? lookup.data : undefined;
  const isTaken = taken === name || answer?.reason === 'subdomain_taken';
  // Names only the server reserves, such as the product's own domain.
  const refused = answer?.reason && answer.reason !== 'subdomain_taken' ? answer.reason : null;

  useEffect(() => () => void (file && URL.revokeObjectURL(file.url)), [file]);

  const apply = (next: StudioBrandDto) => {
    setBrand(next);
    router.refresh();
  };
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    setFileError(null);
    if (!TYPES.includes(chosen.type)) return setFileError(t('logoType'));
    if (chosen.size > LOGO_MAX_BYTES) return setFileError(t('logoSize'));
    setFile({ file: chosen, url: URL.createObjectURL(chosen) });
  };
  const upload = async () => {
    if (!file) return;
    const body = new FormData();
    body.set('file', file.file);
    setBusy('logo');
    setFileError(null);
    try {
      apply(await api<StudioBrandDto>(`${path}/logo`, { method: 'PUT', body }));
      setFile(null);
      keepFocus();
      toast({ message: t('logoSaved') });
    } catch (error) {
      setFileError(problem(error));
    } finally {
      setBusy(null);
    }
  };
  const removeLogo = async () => {
    try {
      apply(await api<StudioBrandDto>(`${path}/logo`, { method: 'DELETE' }));
      keepFocus();
    } catch (error) {
      setFileError(problem(error));
      throw error;
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !accentOk || nameProblem || isTaken) return;
    setBusy('look');
    setFailure(null);
    const body = {
      ...(hex !== (brand.accentColor ?? '') ? { accentColor: hex || null } : {}),
      ...(name !== (brand.subdomain ?? '') ? { subdomain: name || null } : {}),
    };
    try {
      if (Object.keys(body).length > 0) {
        const next = await api<StudioBrandDto>(path, { method: 'PATCH', body });
        apply(next);
        setAccent(next.accentColor ?? '');
        setSubdomain(next.subdomain ?? '');
      }
      toast({ message: t('saved') });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'subdomain_taken') setTaken(name);
      else setFailure(problem(error));
    } finally {
      setBusy(null);
    }
  };

  const logo = file?.url ?? brand.logoUrl;
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      {!brand.available && writable ? (
        <Notice className="mb-6 max-w-2xl" action={<StudioPlanLink from="brand" />}>
          {t('planNotice')}
        </Notice>
      ) : null}
      {!owner ? <Notice className="mb-6 max-w-2xl">{t('ownerOnly')}</Notice> : null}

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="min-w-0 [&_section]:lg:grid-cols-1 [&_section]:lg:gap-4">
          <Section title={t('logo')} description={t('logoHint')}>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-20 w-40 items-center justify-center border border-line bg-surface p-2">
                {logo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a blob or an API file
                  <img
                    src={logo}
                    alt={t('logoAlt')}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <span className="text-caption text-text-muted">{t('noLogo')}</span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  ref={picker}
                  type="file"
                  accept={TYPES.join(',')}
                  onChange={choose}
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                />
                <Button
                  ref={pickButton}
                  icon={Upload}
                  disabled={!editable}
                  onClick={() => picker.current?.click()}
                >
                  {t(brand.logoUrl ? 'replaceLogo' : 'chooseLogo')}
                </Button>
                {file ? (
                  <>
                    <Button
                      variant="primary"
                      loading={busy === 'logo'}
                      onClick={() => void upload()}
                    >
                      {t('saveLogo')}
                    </Button>
                    <Button
                      variant="quiet"
                      onClick={() => {
                        setFile(null);
                        keepFocus();
                      }}
                    >
                      {common('cancel')}
                    </Button>
                  </>
                ) : brand.logoUrl && owner && writable ? (
                  <ConfirmDialog
                    trigger={<Button variant="quiet">{t('removeLogo')}</Button>}
                    title={t('removeLogoTitle')}
                    description={t('removeLogoBody')}
                    confirmLabel={t('removeLogo')}
                    onConfirm={removeLogo}
                  />
                ) : null}
              </div>
            </div>
            {fileError ? <FieldError>{fileError}</FieldError> : null}
          </Section>

          <form onSubmit={(event) => void save(event)} method="post" noValidate>
            <Section title={t('accent')} description={t('accentHint')}>
              <AccentField value={accent} onChange={setAccent} disabled={!editable} />
              {accent && editable ? (
                <div>
                  <Button size="sm" variant="quiet" onClick={() => setAccent('')}>
                    {t('defaultColor')}
                  </Button>
                </div>
              ) : null}
            </Section>
            <Section title={t('subdomain')} description={t('subdomainHint')}>
              <Field
                label={t('subdomainLabel')}
                error={
                  nameProblem || refused
                    ? t((nameProblem ?? refused)!)
                    : isTaken
                      ? t('subdomainTaken')
                      : null
                }
                hint={
                  answer?.available && !isTaken
                    ? t('subdomainFree', { address: `${name}.${brand.domain}` })
                    : name
                      ? t('address', { address: `${name}.${brand.domain}` })
                      : null
                }
              >
                <div className="flex items-center gap-2">
                  <Input
                    value={subdomain}
                    disabled={!editable}
                    maxLength={32}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    onChange={(e) => setSubdomain(e.target.value.toLowerCase())}
                  />
                  <span className="shrink-0 text-text-muted">.{brand.domain}</span>
                </div>
              </Field>
            </Section>
            {failure ? <InlineError className="mb-4">{failure}</InlineError> : null}
            <div className="border-t border-line-strong pt-4">
              <Button
                type="submit"
                variant="primary"
                loading={busy === 'look'}
                disabled={!editable || !accentOk || Boolean(nameProblem ?? refused) || isTaken}
              >
                {t('save')}
              </Button>
            </div>
          </form>
        </div>

        <div className="min-w-0 lg:sticky lg:top-6 lg:self-start">
          <h2 className="mb-3 font-display text-display-s">{t('preview')}</h2>
          <BrandPreview
            product={product}
            brand={previewBrand(brand, {
              name: studioName,
              logoUrl: logo,
              accentColor: accentOk ? hex || null : brand.accentColor,
            })}
          />
        </div>
      </div>
    </>
  );
}

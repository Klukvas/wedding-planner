'use client';

import { LIMITS } from '@wp/config/limits';
import type { Focus, MediaSlot, SiteEditorDto, SiteImage } from '@wp/core/contracts/site';
import { GALLERY_LIMIT } from '@wp/core/site/media';
import { ArrowDown, ArrowUp, Crosshair, ImagePlus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';
import { Picture } from '@/templates/picture';
import { getTemplate } from '@/templates/registry';
import { FocusPicker } from '../focus-picker';
import { TextField } from './text-field';
import type { PanelProps } from './types';

const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
const ORNAMENTS = ['vignette', 'background', 'monogram'] as const;

/** A thumbnail that opens the framing of its photograph. */
function FrameButton({
  image,
  label,
  open,
  onToggle,
}: {
  image: SiteImage;
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="relative block size-24 shrink-0 cursor-pointer rounded-m"
      aria-label={label}
      aria-expanded={open}
      onClick={onToggle}
    >
      <Thumb image={image} />
      <span
        aria-hidden="true"
        className="absolute right-1 bottom-1 grid size-7 place-items-center rounded-full border border-line-strong bg-surface text-text"
      >
        <Crosshair size={16} />
      </span>
    </button>
  );
}

function Thumb({ image }: { image: SiteImage }) {
  return (
    <Picture
      image={image}
      sizes="96px"
      className="block size-24 shrink-0 overflow-hidden rounded-m bg-surface-sunken [&_img]:size-full [&_img]:object-cover"
    />
  );
}

/** A button that opens the file picker. */
function Upload({
  label,
  multiple,
  busy,
  disabled,
  onFiles,
}: {
  label: string;
  multiple?: boolean;
  busy: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        icon={ImagePlus}
        loading={busy}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple={multiple}
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}

export function PhotosPanel({ weddingId, draft }: PanelProps) {
  const t = useTranslations('site.editor.photos');
  const toast = useToast();
  const errorText = useErrorText();
  const { view, change } = draft;
  const [busy, setBusy] = useState<string | null>(null);
  /** The photograph whose framing is open. */
  const [framing, setFraming] = useState<string | null>(null);
  const { slots, gallery } = view.media;
  const template = getTemplate(view.templateKey);

  const upload = async (target: MediaSlot | 'gallery', files: File[]) => {
    setBusy(target);
    try {
      for (const file of files) {
        if (file.size > LIMITS.uploadMaxBytes) throw new ApiError('payload_too_large', 413);
        const body = new FormData();
        body.set('target', target);
        body.set('file', file);
        await draft.run(() =>
          api<SiteEditorDto>(`/weddings/${weddingId}/site/media`, { method: 'POST', body }),
        );
      }
    } catch (error) {
      const message = errorText(error);
      toast({ id: message, tone: 'error', message });
    } finally {
      setBusy(null);
    }
  };

  const saveFocus = async (id: string, focus: Focus) => {
    try {
      await draft.run(() =>
        api<SiteEditorDto>(`/weddings/${weddingId}/site/media/${id}/focus`, {
          method: 'PUT',
          body: focus,
        }),
      );
    } catch (error) {
      const message = errorText(error);
      toast({ id: message, tone: 'error', message });
    }
  };
  const frameButton = (image: SiteImage, name: string) => (
    <FrameButton
      image={image}
      label={t('focusOpen', { name })}
      open={framing === image.id}
      onToggle={() => setFraming(framing === image.id ? null : image.id)}
    />
  );
  const picker = (image: SiteImage) =>
    framing === image.id ? (
      <div className="grid w-full gap-2">
        <p className="text-caption text-text-muted">{t('focusHint')}</p>
        <FocusPicker
          key={image.id}
          image={image}
          label={(x, y) => t('focusArea', { x, y })}
          onSave={(focus) => void saveFocus(image.id, focus)}
        />
        <Button className="justify-self-start" onClick={() => setFraming(null)}>
          {t('focusDone')}
        </Button>
      </div>
    ) : null;

  const arrange = (list: readonly SiteImage[]) =>
    change({ gallery: list.map(({ id, alt }) => ({ id, alt })) });
  const move = (from: number, to: number) => {
    const list = [...gallery];
    list.splice(to, 0, ...list.splice(from, 1));
    arrange(list);
  };

  const single = (slot: 'hero' | 'story', title: string, hint?: string) => {
    const image = slots[slot];
    return (
      <section className="grid gap-2">
        <h2 className="font-medium">{title}</h2>
        {hint ? <p className="text-caption text-text-muted">{hint}</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          {image ? slot === 'hero' ? frameButton(image, title) : <Thumb image={image} /> : null}
          <Upload
            label={image ? t('replace') : t('upload')}
            busy={busy === slot}
            onFiles={(files) => void upload(slot, files.slice(0, 1))}
          />
          {image ? (
            <Button variant="quiet" onClick={() => change({ slots: { [slot]: null } })}>
              {t('removeNamed', { name: title })}
            </Button>
          ) : null}
        </div>
        {image && slot === 'hero' ? picker(image) : null}
      </section>
    );
  };

  const ornaments = ORNAMENTS.filter((slot) => slots[slot]);

  return (
    <div className="grid gap-8">
      <p className="text-caption text-text-muted">{t('formats')}</p>
      <p role="status" className="sr-only">
        {busy ? t('uploading') : ''}
      </p>

      {template.slots.includes('hero') ? (
        single('hero', t('hero'), t('heroHint'))
      ) : (
        <section className="grid gap-1">
          <h2 className="font-medium">{t('hero')}</h2>
          <p className="text-caption text-text-muted">{t('noHero')}</p>
        </section>
      )}
      {single('story', t('story'))}

      <section className="grid gap-3">
        <h2 className="font-medium">{t('gallery')}</h2>
        <p className="text-caption text-text-muted">{t('galleryHint', { limit: GALLERY_LIMIT })}</p>
        {gallery.length ? (
          <ul className="grid gap-4">
            {gallery.map((image, i) => (
              <li key={image.id} className="flex flex-wrap gap-3">
                {frameButton(image, t('galleryPhoto', { n: i + 1 }))}
                <div className="grid min-w-0 flex-1 content-between gap-1">
                  <TextField
                    label={t('alt', { n: i + 1 })}
                    value={image.alt}
                    max={160}
                    onValueChange={(alt) =>
                      arrange(gallery.map((entry, j) => (j === i ? { ...entry, alt } : entry)))
                    }
                  />
                  <div className="flex justify-end gap-1">
                    <IconButton
                      icon={ArrowUp}
                      label={t('earlier', { n: i + 1 })}
                      disabled={i === 0}
                      onClick={() => move(i, i - 1)}
                    />
                    <IconButton
                      icon={ArrowDown}
                      label={t('later', { n: i + 1 })}
                      disabled={i === gallery.length - 1}
                      onClick={() => move(i, i + 1)}
                    />
                    <IconButton
                      icon={Trash2}
                      label={t('removeOne', { n: i + 1 })}
                      onClick={() => arrange(gallery.filter((_, j) => j !== i))}
                    />
                  </div>
                </div>
                {picker(image)}
              </li>
            ))}
          </ul>
        ) : null}
        <div>
          <Upload
            label={t('add')}
            multiple
            busy={busy === 'gallery'}
            disabled={gallery.length >= GALLERY_LIMIT}
            onFiles={(files) =>
              void upload('gallery', files.slice(0, GALLERY_LIMIT - gallery.length))
            }
          />
        </div>
        <p className="text-caption text-text-muted">{t('altHint')}</p>
      </section>

      {ornaments.length ? (
        <section className="grid gap-3">
          <h2 className="font-medium">{t('ornaments')}</h2>
          {ornaments.map((slot) => (
            <div key={slot} className="flex items-center gap-3">
              <Thumb image={slots[slot]!} />
              <span className="min-w-0 flex-1">{t(`slots.${slot}`)}</span>
              <Button variant="quiet" onClick={() => change({ slots: { [slot]: null } })}>
                {t('removeNamed', { name: t(`slots.${slot}`) })}
              </Button>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

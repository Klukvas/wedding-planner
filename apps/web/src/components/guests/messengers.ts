export const MESSENGERS = ['telegram', 'whatsapp', 'viber'] as const;
export type Messenger = (typeof MESSENGERS)[number];

/** Share links of the messengers, each taking the message and the invitation address. */
export function messengerUrl(
  messenger: Messenger,
  message: string,
  url: string,
  phoneE164: string | null,
): string {
  const whole = encodeURIComponent(`${message}\n${url}`);
  switch (messenger) {
    case 'telegram':
      // The address has its own field; repeating it in the text would print it twice.
      return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(message)}`;
    case 'whatsapp':
      return `https://wa.me/${phoneE164?.replace(/\D/g, '') ?? ''}?text=${whole}`;
    case 'viber':
      return `viber://forward?text=${whole}`;
  }
}

import { z } from 'zod';

export interface Sender {
  email: string;
  name?: string;
}

/** Outer dotenv quotes are already gone. Only the display name itself may be quoted. */
export function parseSender(value: string): Sender {
  if (z.email().safeParse(value).success) return { email: value };
  const match = /^(?:"([^"<>\r\n]+)"|([^"<>\r\n]+?)) +<([^<>\r\n]+)>$/.exec(value);
  const name = (match?.[1] ?? match?.[2])?.trim();
  const email = match?.[3];
  if (
    !name ||
    [...name].length > 70 ||
    (!match?.[1] && /[,@;]/.test(name)) ||
    !email ||
    !z.email().safeParse(email).success
  ) {
    throw new Error('Invalid MAIL_FROM');
  }
  return { email, name };
}

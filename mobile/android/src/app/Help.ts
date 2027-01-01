import { publisherOf, waysOut, type Ways } from '../core/Contact';
import type { Message } from '../core/Models';
import product from '../generated/product.json';
import { t } from '../ui/L10n';
import { brand, useContact } from './Brand';
import type { Server } from './Servers';

type Place = Pick<Server, 'id' | 'name' | 'origin'>;

/** Who publishes this app: who answers where a server says nothing. Empty until someone publishes it (docs/branding.md). */
const publisher = publisherOf(product.publisher);

/** Where this server's people find help and the privacy policy, for a screen that is drawn again when it changes. */
export const useWays = ({ id, origin }: Place): Ways => waysOut({ contact: useContact(id), origin }, publisher);

/** What someone says is wrong with a message, and who it goes to. With no e-mail and no page, only the person takes it on. */
export interface Report {
  readonly text: string;
  readonly email: string | null;
  /** The same, as a link that opens the phone's e-mail. */
  readonly mail: string | null;
  readonly page: string | null;
}

/** Help, and a way to report something: with the company of the server that is open, or who publishes the app. (Help.swift) */
export const Help = {
  /** Where the QR code (and the link) that connects this phone is. */
  get whereToConnect(): string {
    return t('No computador: Configurações › Celular › Seu iPhone › Conectar meu iPhone. Num servidor: no navegador, Configurações › Pessoas › Conectar um celular.');
  },

  /** The help page, or else an e-mail. Null: nobody said how to reach them. */
  support({ email, page }: Ways): string | null {
    return page ?? (email === null ? null : mail(email, t('%@ no Android', brand.name), ''));
  },

  /** An e-mail about anything (abuse, a problem, a question), or else the help page. */
  problem({ email, page }: Ways): string | null {
    return email === null ? page : mail(email, t('%@ no Android', brand.name), '');
  },

  /** A reply or a message: what it said, who said it, where. */
  report(message: Pick<Message, 'id' | 'text'>, by: string, server: Place): Report {
    const { email, page } = waysOut({ contact: brand.contactOf(server.id), origin: server.origin }, publisher);
    const subject = t('Denúncia: uma mensagem em %@', brand.name);
    const body = t('Conte o que há de errado com esta mensagem (opcional):\n\n\n---\nDe: %@\nServidor: %@\nMensagem: %@\n\n%@', by, server.name, message.id, message.text);
    return { text: `${subject}\n\n${body}`, email, mail: email === null ? null : mail(email, subject, body), page };
  },
};

/** Cut by whole signs: half an emoji, at the cut or in what was written, can't go in a link. */
function inLink(text: string, longest = text.length): string {
  return encodeURIComponent([...text].slice(0, longest).join('').replace(/[\uD800-\uDFFF]/gu, '\uFFFD'));
}

/** The name before the @ goes as it is read: a "%2C" in it is no comma, which would add someone else. */
function mail(email: string, subject: string, body: string): string {
  const at = email.lastIndexOf('@');
  return `mailto:${inLink(email.slice(0, at))}${email.slice(at)}?subject=${inLink(subject)}&body=${inLink(body, 4000)}`;
}

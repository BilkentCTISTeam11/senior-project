/**
 * The local mail sink for the mail e2e suites: Mailpit started by the CI compose override (infra/docker-compose.ci.yml,
 * loopback ports 51025 SMTP / 58025 API). The suites send through the real SMTP adapter into it and read what arrived.
 * Nothing here can reach a real mailbox: the host is loopback unless MAIL_E2E_SMTP_HOST says otherwise.
 */
export const MAIL_E2E_SMTP = {
  host: process.env.MAIL_E2E_SMTP_HOST ?? '127.0.0.1',
  port: Number(process.env.MAIL_E2E_SMTP_PORT ?? 51025),
};
const API = (process.env.MAIL_E2E_API_URL ?? 'http://127.0.0.1:58025').replace(/\/+$/, '');

export interface SinkMail {
  id: string;
  from: { name: string; address: string };
  to: string[];
  subject: string;
  text: string;
  html: string;
}

interface Summary {
  ID: string;
  From: { Name: string; Address: string };
  To: { Name: string; Address: string }[];
  Subject: string;
}

export async function sinkReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${API}/api/v1/info`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Every mail the sink holds for this address (exact match on a To address). */
export async function mailsTo(address: string): Promise<SinkMail[]> {
  const res = await fetch(`${API}/api/v1/search?limit=200&query=${encodeURIComponent(`to:"${address}"`)}`);
  if (!res.ok) throw new Error(`mailpit search ${res.status}`);
  const body = (await res.json()) as { messages: Summary[] };
  const mine = body.messages.filter((m) => m.To.some((to) => to.Address.toLowerCase() === address.toLowerCase()));
  return Promise.all(
    mine.map(async (m) => {
      const full = (await (await fetch(`${API}/api/v1/message/${m.ID}`)).json()) as { Text: string; HTML: string };
      return {
        id: m.ID,
        from: { name: m.From.Name, address: m.From.Address },
        to: m.To.map((to) => to.Address),
        subject: m.Subject,
        text: full.Text,
        html: full.HTML,
      };
    }),
  );
}

/**
 * Most sends are fire-and-forget after the response, so wait until `count` mails are there, then keep watching for
 * `settleMs` more: a second copy that arrives a moment later must still fail the "exactly one" assertion.
 */
export async function waitForMails(address: string, count = 1, { timeoutMs = 10_000, settleMs = 750 } = {}): Promise<SinkMail[]> {
  const until = Date.now() + timeoutMs;
  let got = await mailsTo(address);
  while (got.length < count && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    got = await mailsTo(address);
  }
  await new Promise((r) => setTimeout(r, settleMs));
  return mailsTo(address);
}

/** Mails for an address whose subject matches, after waiting as {@link waitForMails} does. */
export async function waitForMail(address: string, subject: RegExp, count = 1): Promise<SinkMail[]> {
  const until = Date.now() + 10_000;
  let got = (await mailsTo(address)).filter((m) => subject.test(m.subject));
  while (got.length < count && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    got = (await mailsTo(address)).filter((m) => subject.test(m.subject));
  }
  await new Promise((r) => setTimeout(r, 750));
  return (await mailsTo(address)).filter((m) => subject.test(m.subject));
}

/** Every http(s) link in both parts of a mail. */
export const linksIn = (m: SinkMail): string[] => [
  ...new Set(`${m.text}\n${m.html}`.match(/https?:\/\/[^\s"<>]+/g)?.map((l) => l.replace(/&amp;/g, '&')) ?? []),
];

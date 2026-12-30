/**
 * QR code tool handlers for the stdio MCP server (v1.35.0).
 *
 * Thin formatting layer over EdgeRouterClient's /api/qr methods — the API owns
 * validation (discriminated payload schemas, type immutability), so handlers
 * surface its errors verbatim and format results for tool output.
 *
 * `domain` is required on every QR tool and never defaulted: the dispatcher
 * (dispatch.ts) refuses a call without one, and the guard below refuses a
 * direct call alike. Without it an omitted domain reached the API's
 * ADMIN_API_DOMAIN fallback and a QR meant for one domain landed on another's
 * host.
 */

import type { EdgeRouterClient, QRCode } from '@bifrost/shared';
import { isInvalidQRRow, linkAddress, normalizeRoutePath } from '@bifrost/shared';
import { NO_DOMAIN_ERROR, requireDomain } from './domain.js';
import { errorText, exactJson, storedText, storedTime } from './stored-text.js';

/** A listed QR record that cannot be read (v1.38.0): marked, with the one thing to do. */
export const UNREADABLE_QR_NOTE =
  'UNREADABLE RECORD: stored in a shape that cannot be read. Delete it and create it again.';

function formatQr(qr: QRCode): string {
  const lines = [
    `QR: ${storedText(qr.id)} (${qr.type})`,
    `Domain: ${storedText(qr.domain)}`,
    ...(qr.description ? [`Description: ${storedText(qr.description)}`] : []),
    ...(qr.tags && qr.tags.length > 0 ? [`Tags: ${qr.tags.map(storedText).join(', ')}`] : []),
    `Payload: ${exactJson(qr.payload)}`,
    `Design: ${exactJson(qr.design)}`,
    ...(qr.linkedRoute
      ? [
          `Linked route: ${storedText(linkAddress(qr.linkedRoute.domain, normalizeRoutePath(qr.linkedRoute.path)))} (dynamic — the image encodes the short URL while the route exists)`,
        ]
      : []),
    `Created: ${storedTime(qr.createdAt)} by ${storedText(qr.createdBy)}`,
    `Updated: ${storedTime(qr.updatedAt)}`,
  ];
  return lines.join('\n');
}

function formatError(error: unknown): string {
  return `Error: ${errorText(error)}`;
}

export async function listQrs(
  client: EdgeRouterClient,
  args: {
    domain?: string | undefined;
    type?: string | undefined;
    tag?: string | undefined;
    search?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  },
): Promise<string> {
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const { items, meta } = await client.listQrs({ ...args, domain });
    if (items.length === 0) return 'No QR codes found.';

    // A record that cannot be read is listed and marked (v1.38.0)
    const rows = items.map(qr =>
      isInvalidQRRow(qr)
        ? `- ${storedText(qr.id)} — ${UNREADABLE_QR_NOTE}`
        : `- ${storedText(qr.id)} (${qr.type})${qr.description ? ` — ${storedText(qr.description)}` : ''}${qr.linkedRoute ? ` → ${storedText(qr.linkedRoute.path)}` : ''}`,
    );
    return [
      `${meta.total} QR code(s) (showing ${meta.count}, offset ${meta.offset}):`,
      ...rows,
    ].join('\n');
  } catch (error) {
    return formatError(error);
  }
}

export async function getQr(
  client: EdgeRouterClient,
  args: { id: string; domain?: string | undefined },
): Promise<string> {
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const qr = await client.getQr(args.id, domain);
    return formatQr(qr);
  } catch (error) {
    return formatError(error);
  }
}

export async function createQr(
  client: EdgeRouterClient,
  args: {
    domain?: string | undefined;
    type: string;
    payload: Record<string, unknown>;
    id?: string | undefined;
    description?: string | undefined;
    tags?: string[] | undefined;
    design?: Record<string, unknown> | undefined;
    linkedRoute?: { domain: string; path: string } | undefined;
  },
): Promise<string> {
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const { domain: _domain, ...input } = args;
    const qr = await client.createQr(input, domain);
    return `QR code created.\n\n${formatQr(qr)}`;
  } catch (error) {
    return formatError(error);
  }
}

export async function updateQr(
  client: EdgeRouterClient,
  args: {
    id: string;
    domain?: string | undefined;
    description?: string | undefined;
    tags?: string[] | undefined;
    payload?: Record<string, unknown> | undefined;
    design?: Record<string, unknown> | undefined;
    linkedRoute?: { domain: string; path: string } | undefined;
    clearLinkedRoute?: boolean | undefined;
  },
): Promise<string> {
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const { id, domain: _domain, clearLinkedRoute, ...rest } = args;
    const input: Record<string, unknown> = { ...rest };
    // The REST contract clears the link with an explicit null.
    if (clearLinkedRoute) input['linkedRoute'] = null;

    const qr = await client.updateQr(id, input, domain);
    return `QR code updated.\n\n${formatQr(qr)}`;
  } catch (error) {
    return formatError(error);
  }
}

export async function deleteQr(
  client: EdgeRouterClient,
  args: { id: string; domain?: string | undefined },
): Promise<string> {
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const result = await client.deleteQr(args.id, domain);
    // The deleted record's creation time names the code removed: a code
    // re-created later with the id is another one. The audit row is written after the
    // answer, so nobody knows yet whether it was
    const about =
      typeof result.createdAt === 'number'
        ? `Created ${storedTime(result.createdAt)}. A copy goes to the audit log if it can be written there, without the password and user names of a Wi-Fi code.`
        : 'Its stored record could not be read, so at most its address goes to the audit log.';
    return `QR code deleted: ${storedText(result.id)} (hard delete). ${about}`;
  } catch (error) {
    return formatError(error);
  }
}

export async function getRouteQr(
  client: EdgeRouterClient,
  args: {
    path: string;
    domain?: string | undefined;
    fg?: string | undefined;
    bg?: string | undefined;
    size?: number | undefined;
  },
): Promise<string> {
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const svg = await client.getRouteQrSvg(args.path, {
      domain,
      fg: args.fg,
      bg: args.bg,
      size: args.size,
    });
    return `QR SVG for ${storedText(args.path)} (ephemeral — use create_qr with linkedRoute to persist):\n\n${svg}`;
  } catch (error) {
    return formatError(error);
  }
}

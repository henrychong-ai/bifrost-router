/**
 * R2 Storage tool handlers for MCP server
 */

import { readFileSync, statSync } from 'node:fs';
import {
  type EdgeRouterClient,
  EdgeRouterError,
  formatByteSize,
  getContentTypeFromKey,
  type R2ObjectInfo,
  STORE_MOVE_INCOMPLETE,
  STORE_NOTE_UNREADABLE,
  STORE_WRITE_UNCONFIRMED,
} from '@bifrost/shared';
import { errorText, quotedText, storedLines, storedText } from './stored-text.js';

/** The 5xx answers whose own text says what happened and what to do. */
const TELLING_CODES: readonly (string | undefined)[] = [
  STORE_MOVE_INCOMPLETE,
  STORE_NOTE_UNREADABLE,
  STORE_WRITE_UNCONFIRMED,
];

/**
 * A write that failed. Only a 4xx answer, or one that explains itself, says what
 * was done; after anything else (no answer, an unreadable one, another 5xx) the
 * write may have been carried out, and the caller is told so.
 */
function writeFailure(action: string, error: unknown): string {
  // Also in the description of the two tools: the result is what is read last
  if (error instanceof EdgeRouterError && error.code === STORE_MOVE_INCOMPLETE) {
    return `Error ${action}: ${errorText(error)}\nDelete nothing. Call get_object_meta for the old and the new key, report what exists at each to the user, and let them decide.`;
  }
  const known =
    error instanceof EdgeRouterError &&
    ((error.status >= 400 && error.status < 500) || TELLING_CODES.includes(error.code));
  return known
    ? `Error ${action}: ${errorText(error)}`
    : `Error ${action}: the outcome is unknown (${errorText(error)}). It may have been carried out: check what is stored before repeating it.`;
}

/** The warning of an answer whose note was not saved, as lines to append. */
const noteWarningLines = ({ noteWarning }: R2ObjectInfo): string[] =>
  noteWarning === undefined ? [] : ['', `Warning: ${storedText(noteWarning)}`];

/**
 * Format R2 object metadata for display
 */
function formatObjectInfo(obj: R2ObjectInfo, bucket: string): string {
  const lines = [
    `Object: ${storedText(obj.key)}`,
    `Bucket: ${bucket}`,
    `Size: ${formatByteSize(obj.size)}`,
    `ETag: ${storedText(obj.etag)}`,
    `Uploaded: ${obj.uploaded}`,
  ];

  if (obj.httpMetadata?.contentType) {
    lines.push(`Content-Type: ${storedText(obj.httpMetadata.contentType)}`);
  }
  if (obj.httpMetadata?.cacheControl) {
    lines.push(`Cache-Control: ${storedText(obj.httpMetadata.cacheControl)}`);
  }
  if (obj.httpMetadata?.contentDisposition) {
    lines.push(`Content-Disposition: ${storedText(obj.httpMetadata.contentDisposition)}`);
  }
  if (obj.commentUnreadable) {
    lines.push('Comment: could not be read just now, which does not mean that there is none');
  } else if (obj.comment) {
    const [first, ...block] = storedLines(obj.comment);
    lines.push(`Comment: ${first}`, ...block);
  }

  return lines.join('\n');
}

// 5MB threshold for inline content
const INLINE_SIZE_LIMIT = 5 * 1024 * 1024;
// 25MB upload limit
const MAX_UPLOAD_SIZE = 25 * 1024 * 1024;

/**
 * List accessible R2 buckets
 */
export async function listBuckets(client: EdgeRouterClient): Promise<string> {
  try {
    const response = await client.listBuckets();
    if (response.buckets.length === 0) {
      return 'No R2 buckets accessible with current credentials.';
    }

    const lines = [
      `R2 Buckets (${response.buckets.length} total):`,
      '',
      ...response.buckets.map((b, i) => `${i + 1}. ${b.name} (${b.access})`),
    ];
    return lines.join('\n');
  } catch (error) {
    return `Error listing buckets: ${errorText(error)}`;
  }
}

/**
 * List objects in an R2 bucket
 */
export async function listObjects(
  client: EdgeRouterClient,
  args: {
    bucket: string;
    prefix?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
    delimiter?: string | undefined;
  },
): Promise<string> {
  try {
    const response = await client.listObjects(args.bucket, {
      prefix: args.prefix,
      cursor: args.cursor,
      limit: args.limit,
      delimiter: args.delimiter,
    });

    const lines: string[] = [];
    const label = args.prefix
      ? `Objects in ${args.bucket} (prefix: ${quotedText(args.prefix)})`
      : `Objects in ${args.bucket}`;

    // Show directories (delimited prefixes) first
    if (response.delimitedPrefixes.length > 0) {
      lines.push(`${label}:`);
      lines.push('');
      lines.push('Folders:');
      response.delimitedPrefixes.forEach(prefix => {
        lines.push(`  ${storedText(prefix)}`);
      });
    }

    if (response.objects.length > 0) {
      if (lines.length === 0) {
        lines.push(`${label}:`);
        lines.push('');
      }
      lines.push(lines.length > 2 ? '\nFiles:' : 'Files:');
      response.objects.forEach(obj => {
        const size = formatByteSize(obj.size);
        const type = storedText(obj.httpMetadata?.contentType ?? 'unknown');
        lines.push(`  ${storedText(obj.key)} (${size}, ${type})`);
      });
    }

    if (response.objects.length === 0 && response.delimitedPrefixes.length === 0) {
      return args.prefix
        ? `No objects found in ${args.bucket} with prefix ${quotedText(args.prefix)}.`
        : `No objects found in ${args.bucket}.`;
    }

    if (response.truncated) {
      lines.push('');
      lines.push(`... more results available (use cursor: ${quotedText(String(response.cursor))})`);
    }

    return lines.join('\n');
  } catch (error) {
    return `Error listing objects: ${errorText(error)}`;
  }
}

/**
 * Get object metadata
 */
export async function getObjectMeta(
  client: EdgeRouterClient,
  args: { bucket: string; key: string },
): Promise<string> {
  try {
    const meta = await client.getObjectMeta(args.bucket, args.key);
    return formatObjectInfo(meta, args.bucket);
  } catch (error) {
    return `Error getting object metadata: ${errorText(error)}`;
  }
}

/**
 * Get object content (with size-based strategy)
 */
export async function getObject(
  client: EdgeRouterClient,
  args: { bucket: string; key: string; metadata_only?: boolean | undefined },
): Promise<string> {
  try {
    // Always get metadata first
    const meta = await client.getObjectMeta(args.bucket, args.key);

    if (args.metadata_only) {
      return formatObjectInfo(meta, args.bucket);
    }

    // Check size threshold
    if (meta.size > INLINE_SIZE_LIMIT) {
      return [
        formatObjectInfo(meta, args.bucket),
        '',
        `File too large for inline content (${formatByteSize(meta.size)} > ${formatByteSize(INLINE_SIZE_LIMIT)}).`,
        `Use the Bifrost dashboard or direct API to download this file.`,
      ].join('\n');
    }

    // Download and return as base64
    // Whole, and the very file described above: never more than its size is read
    const body = await client.downloadObject(args.bucket, { ...meta, key: args.key });
    const base64 = Buffer.from(body).toString('base64');

    return [formatObjectInfo(meta, args.bucket), '', `Content (base64):`, base64].join('\n');
  } catch (error) {
    return `Error getting object: ${errorText(error)}`;
  }
}

/**
 * The bytes of a base64 text, or null when it is not one. `Buffer.from` alone
 * skips what it cannot read, so a text that is no base64, or one cut short,
 * would be stored as a broken file and reported as uploaded. Line breaks, the
 * URL-safe alphabet and missing padding are read, as before.
 */
function decodeBase64(text: string): Buffer | null {
  const packed = text.replace(/\s+/g, '');
  const digits = packed.replace(/={1,2}$/, '');
  if (!/^[A-Za-z0-9+/_-]*$/.test(digits) || digits.length % 4 === 1) return null;
  if (digits.length !== packed.length && packed.length % 4 !== 0) return null;
  return Buffer.from(digits, 'base64');
}

/**
 * Upload object from file_path or base64 content
 */
export async function uploadObject(
  client: EdgeRouterClient,
  args: {
    bucket: string;
    key: string;
    file_path?: string | undefined;
    content_base64?: string | undefined;
    content_type?: string | undefined;
    overwrite?: boolean | undefined;
  },
): Promise<string> {
  let sent = false;
  try {
    // Validate: exactly one source must be provided
    if (args.file_path && args.content_base64) {
      return 'Error: Provide either file_path or content_base64, not both.';
    }
    if (!args.file_path && !args.content_base64) {
      return 'Error: Provide either file_path or content_base64.';
    }

    let buffer: Buffer;
    let contentType: string;
    let source: string | undefined;

    if (args.file_path) {
      // File path mode: read from disk
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(args.file_path);
      } catch {
        return `Error: File not found: ${storedText(args.file_path)}`;
      }
      if (!stat.isFile()) {
        return `Error: Path is not a file: ${storedText(args.file_path)}`;
      }

      if (stat.size > MAX_UPLOAD_SIZE) {
        return `Error: File size (${formatByteSize(stat.size)}) exceeds maximum upload size of ${formatByteSize(MAX_UPLOAD_SIZE)}.`;
      }

      buffer = readFileSync(args.file_path);

      const detected = args.content_type ?? getContentTypeFromKey(args.file_path);
      if (!detected) {
        return `Error: Cannot detect content type from file extension. Provide content_type explicitly.`;
      }
      contentType = detected;
      source = args.file_path;
    } else {
      // Base64 mode: decode content
      const decoded = decodeBase64(args.content_base64!);
      if (!decoded) {
        return 'Error: content_base64 is not valid base64. Nothing was uploaded.';
      }
      buffer = decoded;
      const detected = args.content_type ?? getContentTypeFromKey(args.key);
      if (!detected) {
        return 'Error: Cannot detect content type from key extension. Provide content_type explicitly.';
      }
      contentType = detected;
    }

    // Check size limit
    if (buffer.length > MAX_UPLOAD_SIZE) {
      return `Error: File size (${formatByteSize(buffer.length)}) exceeds maximum upload size of ${formatByteSize(MAX_UPLOAD_SIZE)}.`;
    }

    sent = true;
    const result = await client.uploadObject(args.bucket, args.key, buffer, contentType, {
      overwrite: args.overwrite,
    });

    const lines = [
      `File uploaded successfully!`,
      '',
      `Key: ${storedText(result.key)}`,
      `Bucket: ${args.bucket}`,
      `Size: ${formatByteSize(result.size)}`,
    ];

    if (source) {
      lines.push(`Source: ${storedText(source)}`);
    }

    if (result.routeCreated) {
      lines.push('', 'Route created automatically.');
    }
    if (result.routeError) {
      lines.push('', `Route creation failed: ${storedText(result.routeError)}`);
    }
    lines.push(...noteWarningLines(result));

    return lines.join('\n');
  } catch (error) {
    // A file that could not be read never left this machine
    return sent
      ? writeFailure('uploading object', error)
      : `Error uploading object: ${errorText(error)}`;
  }
}

/**
 * Delete an object
 */
export async function deleteObject(
  client: EdgeRouterClient,
  args: { bucket: string; key: string },
): Promise<string> {
  try {
    await client.deleteObject(args.bucket, args.key);
    return `Deleted: ${storedText(args.key)} from ${args.bucket}`;
  } catch (error) {
    return writeFailure('deleting object', error);
  }
}

/**
 * Rename/move an object
 */
export async function renameObject(
  client: EdgeRouterClient,
  args: { bucket: string; old_key: string; new_key: string },
): Promise<string> {
  try {
    const result = await client.renameObject(args.bucket, args.old_key, args.new_key);
    return [
      `Object renamed successfully!`,
      '',
      `From: ${storedText(args.old_key)}`,
      `To: ${storedText(result.key)}`,
      `Bucket: ${args.bucket}`,
      `Size: ${formatByteSize(result.size)}`,
      ...noteWarningLines(result),
    ].join('\n');
  } catch (error) {
    return writeFailure('renaming object', error);
  }
}

/**
 * Move object to a different bucket
 */
export async function moveObject(
  client: EdgeRouterClient,
  args: {
    bucket: string;
    key: string;
    destination_bucket: string;
    destination_key?: string | undefined;
  },
): Promise<string> {
  try {
    const result = await client.moveObject(
      args.bucket,
      args.key,
      args.destination_bucket,
      args.destination_key,
    );
    return [
      'Object moved successfully!',
      '',
      `From: ${args.bucket}/${storedText(args.key)}`,
      `To: ${args.destination_bucket}/${storedText(result.key)}`,
      `Size: ${formatByteSize(result.size)}`,
      ...noteWarningLines(result),
    ].join('\n');
  } catch (error) {
    return writeFailure('moving object', error);
  }
}

/**
 * Update object metadata
 */
export async function updateObjectMetadata(
  client: EdgeRouterClient,
  args: {
    bucket: string;
    key: string;
    content_type?: string | undefined;
    cache_control?: string | undefined;
    content_disposition?: string | undefined;
  },
): Promise<string> {
  try {
    const result = await client.updateObjectMetadata(args.bucket, args.key, {
      contentType: args.content_type,
      cacheControl: args.cache_control,
      contentDisposition: args.content_disposition,
    });

    // A call without a field writes nothing, so it says so
    const fields = [args.content_type, args.cache_control, args.content_disposition];
    const outcome = fields.some(value => value !== undefined)
      ? 'Metadata updated successfully!'
      : 'No field was sent, so nothing was changed.';
    return [outcome, '', formatObjectInfo(result, args.bucket)].join('\n');
  } catch (error) {
    return writeFailure('updating metadata', error);
  }
}

/**
 * Purge CDN cache for an R2 object
 */
export async function handlePurgeCache(
  client: EdgeRouterClient,
  args: {
    bucket: string;
    key: string;
  },
): Promise<string> {
  try {
    const result = await client.purgeCache(args.bucket, args.key);

    const lines = [
      `Cache purge complete!`,
      '',
      `Purged: ${result.purged}`,
      `Failed: ${result.failed}`,
    ];

    if (result.urls.length > 0) {
      lines.push('', 'URLs targeted:');
      for (const url of result.urls) {
        lines.push(`  ${storedText(url)}`);
      }
    }

    if (result.purged === 0 && result.failed === 0) {
      lines.push('', 'Note: No CLOUDFLARE_API_TOKEN configured — URLs collected but not purged.');
    }

    return lines.join('\n');
  } catch (error) {
    return `Error purging cache: ${errorText(error)}`;
  }
}

/**
 * Set or clear the free-text comment on an R2 object (v1.30.0)
 */
export async function updateObjectComment(
  client: EdgeRouterClient,
  args: {
    bucket: string;
    key: string;
    comment: string | null;
  },
): Promise<string> {
  try {
    const result = await client.updateObjectComment(args.bucket, args.key, args.comment);

    if (result.comment === null) {
      return `Comment cleared on ${args.bucket}/${storedText(result.key)}.`;
    }
    return [
      `Comment updated on ${args.bucket}/${storedText(result.key)}:`,
      '',
      ...storedLines(result.comment),
      '',
      `Updated by: ${storedText(result.commentUpdatedBy ?? 'unknown')}`,
    ].join('\n');
  } catch (error) {
    return writeFailure('updating comment', error);
  }
}

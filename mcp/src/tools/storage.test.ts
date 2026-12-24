import { readFileSync, statSync } from 'node:fs';
import { EdgeRouterClient } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', () => ({
  readFileSync: vi.fn<typeof readFileSync>(),
  statSync: vi.fn<typeof statSync>(),
}));

import {
  deleteObject,
  getObject,
  getObjectMeta,
  listBuckets,
  listObjects,
  moveObject,
  renameObject,
  updateObjectComment,
  updateObjectMetadata,
  uploadObject,
} from './storage.js';

const mockObject = {
  key: 'documents/report.pdf',
  size: 1024,
  etag: '"abc123"',
  uploaded: '2024-01-01T00:00:00.000Z',
  httpMetadata: { contentType: 'application/pdf' },
};

/** Whether the server marks the answer as an error (`mcp/src/server.ts`). */
const isFailure = (answer: string) => /^Error[: ]/.test(answer);

/** The details of an object with `extra`, as the tool prints them. */
const shown = async (extra: object) => {
  const client = { getObjectMeta: async () => ({ ...mockObject, ...extra }) };
  return getObjectMeta(client as unknown as EdgeRouterClient, { bucket: 'files', key: 'a' });
};

describe('Storage tool handlers', () => {
  let mockClient: EdgeRouterClient;

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient = {
      listBuckets: vi.fn<EdgeRouterClient['listBuckets']>(),
      listObjects: vi.fn<EdgeRouterClient['listObjects']>(),
      getObjectMeta: vi.fn<EdgeRouterClient['getObjectMeta']>(),
      downloadObject: vi.fn<EdgeRouterClient['downloadObject']>(),
      uploadObject: vi.fn<EdgeRouterClient['uploadObject']>(),
      deleteObject: vi.fn<EdgeRouterClient['deleteObject']>(),
      renameObject: vi.fn<EdgeRouterClient['renameObject']>(),
      moveObject: vi.fn<EdgeRouterClient['moveObject']>(),
      updateObjectMetadata: vi.fn<EdgeRouterClient['updateObjectMetadata']>(),
      updateObjectComment: vi.fn<EdgeRouterClient['updateObjectComment']>(),
    } as unknown as EdgeRouterClient;
  });

  describe('listBuckets', () => {
    it('returns formatted bucket list', async () => {
      vi.mocked(mockClient.listBuckets).mockResolvedValue({
        buckets: [
          { name: 'files', access: 'read-write' },
          { name: 'assets', access: 'read-only' },
        ],
      });

      const result = await listBuckets(mockClient);

      expect(result).toContain('R2 Buckets (2 total)');
      expect(result).toContain('files (read-write)');
      expect(result).toContain('assets (read-only)');
    });

    it('returns message when no buckets accessible', async () => {
      vi.mocked(mockClient.listBuckets).mockResolvedValue({ buckets: [] });

      const result = await listBuckets(mockClient);

      expect(result).toContain('No R2 buckets accessible');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.listBuckets).mockRejectedValue(new Error('Unauthorized'));

      const result = await listBuckets(mockClient);

      expect(result).toContain('Error listing buckets');
      expect(result).toContain('Unauthorized');
    });
  });

  describe('listObjects', () => {
    it('returns formatted object list', async () => {
      vi.mocked(mockClient.listObjects).mockResolvedValue({
        objects: [mockObject],
        truncated: false,
        delimitedPrefixes: [],
      });

      const result = await listObjects(mockClient, { bucket: 'files' });

      expect(result).toContain('Objects in files');
      expect(result).toContain('documents/report.pdf');
      expect(result).toContain('application/pdf');
    });

    it('shows prefix in label', async () => {
      vi.mocked(mockClient.listObjects).mockResolvedValue({
        objects: [mockObject],
        truncated: false,
        delimitedPrefixes: [],
      });

      const result = await listObjects(mockClient, {
        bucket: 'files',
        prefix: 'docs/',
      });

      expect(result).toContain('prefix: "docs/"');
    });

    it('returns message for empty results', async () => {
      vi.mocked(mockClient.listObjects).mockResolvedValue({
        objects: [],
        truncated: false,
        delimitedPrefixes: [],
      });

      const result = await listObjects(mockClient, { bucket: 'files' });

      expect(result).toContain('No objects found in files');
    });

    it('shows truncation cursor when results are truncated', async () => {
      vi.mocked(mockClient.listObjects).mockResolvedValue({
        objects: [mockObject],
        truncated: true,
        cursor: 'next-page-cursor',
        delimitedPrefixes: [],
      });

      const result = await listObjects(mockClient, { bucket: 'files' });

      expect(result).toContain('more results available');
      expect(result).toContain('next-page-cursor');
    });

    it('shows delimited prefixes as folders', async () => {
      vi.mocked(mockClient.listObjects).mockResolvedValue({
        objects: [],
        truncated: false,
        delimitedPrefixes: ['images/', 'documents/'],
      });

      const result = await listObjects(mockClient, { bucket: 'files' });

      expect(result).toContain('Folders');
      expect(result).toContain('images/');
      expect(result).toContain('documents/');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.listObjects).mockRejectedValue(new Error('Bucket not found'));

      const result = await listObjects(mockClient, { bucket: 'invalid' });

      expect(result).toContain('Error listing objects');
      expect(result).toContain('Bucket not found');
    });
  });

  describe('getObjectMeta', () => {
    it('shows the note, that it could not be read, or neither', async () => {
      expect(await shown({ comment: 'Q2 pack' })).toContain('\nComment: Q2 pack');
      expect(await shown({ comment: 'one\ntwo' })).toContain('\n| one\n| two');
      expect(await shown({ commentUnreadable: true })).toContain('Comment: could not be read');
      expect(await shown({})).not.toContain('Comment');
    });

    it('returns formatted metadata', async () => {
      vi.mocked(mockClient.getObjectMeta).mockResolvedValue(mockObject);

      const result = await getObjectMeta(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
      });

      expect(result).toContain('Object: documents/report.pdf');
      expect(result).toContain('Bucket: files');
      expect(result).toContain('ETag: "abc123"');
      expect(result).toContain('Content-Type: application/pdf');
    });

    it('formats sizes with the shared formatter, TB included', async () => {
      for (const [size, text] of [
        [0, '0 B'],
        [1536, '1.5 KB'],
        [1024 ** 3, '1.0 GB'],
        [2 * 1024 ** 4, '2.0 TB'],
      ] as const) {
        vi.mocked(mockClient.getObjectMeta).mockResolvedValue({ ...mockObject, size });
        const result = await getObjectMeta(mockClient, {
          bucket: 'files',
          key: 'documents/report.pdf',
        });
        expect(result).toContain(`Size: ${text}`);
        expect(result).not.toContain('undefined');
      }
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getObjectMeta).mockRejectedValue(new Error('Object not found'));

      const result = await getObjectMeta(mockClient, {
        bucket: 'files',
        key: 'missing.pdf',
      });

      expect(result).toContain('Error getting object metadata');
      expect(result).toContain('Object not found');
    });
  });

  describe('getObject', () => {
    it('returns base64 content for small files', async () => {
      vi.mocked(mockClient.getObjectMeta).mockResolvedValue(mockObject);
      vi.mocked(mockClient.downloadObject).mockResolvedValue(new ArrayBuffer(1024));

      const result = await getObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
      });

      expect(result).toContain('Object: documents/report.pdf');
      expect(result).toContain('Content (base64)');
      // The very file the details describe
      const { size, etag } = mockObject;
      expect(mockClient.downloadObject).toHaveBeenCalledWith(
        'files',
        expect.objectContaining({ key: 'documents/report.pdf', size, etag }),
      );
    });

    it('returns size warning for large files', async () => {
      const largeObject = { ...mockObject, size: 10 * 1024 * 1024 }; // 10MB
      vi.mocked(mockClient.getObjectMeta).mockResolvedValue(largeObject);

      const result = await getObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
      });

      expect(result).toContain('File too large for inline content');
      expect(mockClient.downloadObject).not.toHaveBeenCalled();
    });

    it('returns metadata only when metadata_only is true', async () => {
      vi.mocked(mockClient.getObjectMeta).mockResolvedValue(mockObject);

      const result = await getObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        metadata_only: true,
      });

      expect(result).toContain('Object: documents/report.pdf');
      expect(result).not.toContain('Content (base64)');
      expect(mockClient.downloadObject).not.toHaveBeenCalled();
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getObjectMeta).mockRejectedValue(new Error('Access denied'));

      const result = await getObject(mockClient, {
        bucket: 'files',
        key: 'secret.pdf',
      });

      expect(result).toContain('Error getting object');
      expect(result).toContain('Access denied');
    });
  });

  describe('uploadObject', () => {
    it('returns success message', async () => {
      vi.mocked(mockClient.uploadObject).mockResolvedValue({
        key: 'documents/report.pdf',
        size: 1024,
        etag: '"abc123"',
        uploaded: '2024-01-01T00:00:00.000Z',
      });

      const content = Buffer.from('test content').toString('base64');
      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        content_base64: content,
        content_type: 'application/pdf',
      });

      expect(result).toContain('File uploaded successfully');
      expect(result).toContain('Key: documents/report.pdf');
      expect(result).toContain('Bucket: files');
    });

    it('rejects files exceeding 25MB', async () => {
      // Create a base64 string that decodes to > 25MB
      const largeBuffer = Buffer.alloc(26 * 1024 * 1024);
      const content = largeBuffer.toString('base64');

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'large-file.bin',
        content_base64: content,
        content_type: 'application/octet-stream',
      });

      expect(result).toContain('exceeds maximum upload size');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it('shows route creation info when applicable', async () => {
      vi.mocked(mockClient.uploadObject).mockResolvedValue({
        key: 'documents/report.pdf',
        size: 1024,
        etag: '"abc123"',
        uploaded: '2024-01-01T00:00:00.000Z',
        routeCreated: true,
      });

      const content = Buffer.from('test').toString('base64');
      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        content_base64: content,
        content_type: 'application/pdf',
      });

      expect(result).toContain('Route created automatically');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.uploadObject).mockRejectedValue(new Error('Bucket full'));

      const content = Buffer.from('test').toString('base64');
      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'doc.pdf',
        content_base64: content,
        content_type: 'application/pdf',
      });

      expect(result).toContain('Error uploading object');
      expect(result).toContain('Bucket full');
    });

    it('uploads from file_path', async () => {
      const fileContent = Buffer.from('file content here');
      vi.mocked(statSync).mockReturnValue({ isFile: () => true } as ReturnType<typeof statSync>);
      vi.mocked(readFileSync).mockReturnValue(fileContent);
      vi.mocked(mockClient.uploadObject).mockResolvedValue({
        key: 'images/photo.png',
        size: fileContent.length,
        etag: '"def456"',
        uploaded: '2024-01-01T00:00:00.000Z',
      });

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'images/photo.png',
        file_path: '/tmp/photo.png',
      });

      expect(result).toContain('File uploaded successfully');
      expect(result).toContain('Source: /tmp/photo.png');
      expect(mockClient.uploadObject).toHaveBeenCalledWith(
        'files',
        'images/photo.png',
        fileContent,
        'image/png',
        { overwrite: undefined },
      );
    });

    it('auto-detects content type from extension', async () => {
      vi.mocked(statSync).mockReturnValue({ isFile: () => true } as ReturnType<typeof statSync>);
      vi.mocked(readFileSync).mockReturnValue(Buffer.from('{}'));
      vi.mocked(mockClient.uploadObject).mockResolvedValue({
        key: 'data.json',
        size: 2,
        etag: '"e"',
        uploaded: '2024-01-01T00:00:00.000Z',
      });

      await uploadObject(mockClient, {
        bucket: 'files',
        key: 'data.json',
        file_path: '/tmp/data.json',
      });

      expect(mockClient.uploadObject).toHaveBeenCalledWith(
        'files',
        'data.json',
        expect.any(Buffer),
        'application/json',
        { overwrite: undefined },
      );
    });

    it('uses explicit content_type over auto-detection', async () => {
      vi.mocked(statSync).mockReturnValue({ isFile: () => true } as ReturnType<typeof statSync>);
      vi.mocked(readFileSync).mockReturnValue(Buffer.from('data'));
      vi.mocked(mockClient.uploadObject).mockResolvedValue({
        key: 'file.bin',
        size: 4,
        etag: '"f"',
        uploaded: '2024-01-01T00:00:00.000Z',
      });

      await uploadObject(mockClient, {
        bucket: 'files',
        key: 'file.bin',
        file_path: '/tmp/file.png',
        content_type: 'application/octet-stream',
      });

      expect(mockClient.uploadObject).toHaveBeenCalledWith(
        'files',
        'file.bin',
        expect.any(Buffer),
        'application/octet-stream',
        { overwrite: undefined },
      );
    });

    it('rejects files exceeding 25MB via file_path before reading', async () => {
      vi.mocked(statSync).mockReturnValue({
        isFile: () => true,
        size: 26 * 1024 * 1024,
      } as ReturnType<typeof statSync>);

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'huge.bin',
        file_path: '/tmp/huge.bin',
        content_type: 'application/octet-stream',
      });

      expect(result).toContain('exceeds maximum upload size');
      expect(readFileSync).not.toHaveBeenCalled();
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it('errors when file not found', async () => {
      vi.mocked(statSync).mockImplementation(() => {
        throw new Error('ENOENT');
      });

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'missing.png',
        file_path: '/tmp/missing.png',
      });

      expect(result).toContain('Error: File not found');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it('errors when path is a directory', async () => {
      vi.mocked(statSync).mockReturnValue({ isFile: () => false } as ReturnType<typeof statSync>);

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'dir',
        file_path: '/tmp/somedir',
      });

      expect(result).toContain('Error: Path is not a file');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it('errors on unknown extension without explicit content_type', async () => {
      vi.mocked(statSync).mockReturnValue({ isFile: () => true } as ReturnType<typeof statSync>);
      vi.mocked(readFileSync).mockReturnValue(Buffer.from('data'));

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'file.xyz',
        file_path: '/tmp/file.xyz',
      });

      expect(result).toContain('Cannot detect content type');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it('errors when both file_path and content_base64 provided', async () => {
      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'file.png',
        file_path: '/tmp/file.png',
        content_base64: 'abc123',
      });

      expect(result).toContain('not both');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it('errors when neither file_path nor content_base64 provided', async () => {
      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'file.png',
      });

      expect(result).toContain('Provide either file_path or content_base64');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });

    it.each(['not base64!', 'QUJDR', 'QUI=QUI=', '%%%', 'QQ=', 'QUJD='])(
      'refuses content that is not base64, and sends nothing: %s',
      async content_base64 => {
        const result = await uploadObject(mockClient, {
          bucket: 'files',
          key: 'a.txt',
          content_base64,
          overwrite: true,
        });
        expect(result).toBe('Error: content_base64 is not valid base64. Nothing was uploaded.');
        expect(mockClient.uploadObject).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['padded', 'aGk/fg=='],
      ['without padding', 'aGk/fg'],
      ['in the URL-safe alphabet', 'aGk_fg'],
      ['with line breaks', 'aGk/\r\nfg==\n'],
    ])('reads base64 %s', async (_how, content_base64) => {
      vi.mocked(mockClient.uploadObject).mockResolvedValue({ key: 'a.txt', size: 4 } as never);
      await uploadObject(mockClient, { bucket: 'files', key: 'a.txt', content_base64 });
      const sent = vi.mocked(mockClient.uploadObject).mock.calls[0]?.[2];
      expect(Buffer.from(sent as Buffer).toString()).toBe('hi?~');
    });

    it('auto-detects content_type from key when content_base64 used without content_type', async () => {
      vi.mocked(mockClient.uploadObject).mockResolvedValue({
        key: 'file.png',
        size: 4,
        etag: '"abc"',
        uploaded: new Date().toISOString(),
      });

      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'file.png',
        content_base64: Buffer.from('test').toString('base64'),
      });

      expect(result).toContain('uploaded successfully');
      expect(mockClient.uploadObject).toHaveBeenCalled();
    });

    it('errors when content_base64 used without content_type and unknown extension', async () => {
      const result = await uploadObject(mockClient, {
        bucket: 'files',
        key: 'file.xyz',
        content_base64: Buffer.from('test').toString('base64'),
      });

      expect(result).toContain('Cannot detect content type');
      expect(mockClient.uploadObject).not.toHaveBeenCalled();
    });
  });

  describe('deleteObject', () => {
    it('returns success message', async () => {
      vi.mocked(mockClient.deleteObject).mockResolvedValue(undefined);

      const result = await deleteObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
      });

      expect(result).toContain('Deleted');
      expect(result).toContain('documents/report.pdf');
      expect(result).toContain('files');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.deleteObject).mockRejectedValue(new Error('Object not found'));

      const result = await deleteObject(mockClient, {
        bucket: 'files',
        key: 'missing.pdf',
      });

      expect(result).toContain('Error deleting object');
      expect(result).toContain('Object not found');
    });
  });

  describe('renameObject', () => {
    it('returns success message with old and new keys', async () => {
      vi.mocked(mockClient.renameObject).mockResolvedValue({
        ...mockObject,
        key: 'documents/new-report.pdf',
      });

      const result = await renameObject(mockClient, {
        bucket: 'files',
        old_key: 'documents/report.pdf',
        new_key: 'documents/new-report.pdf',
      });

      expect(result).toContain('Object renamed successfully');
      expect(result).toContain('From: documents/report.pdf');
      expect(result).toContain('To: documents/new-report.pdf');
      expect(result).toContain('Bucket: files');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.renameObject).mockRejectedValue(new Error('Source not found'));

      const result = await renameObject(mockClient, {
        bucket: 'files',
        old_key: 'old.pdf',
        new_key: 'new.pdf',
      });

      expect(result).toContain('Error renaming object');
      expect(result).toContain('Source not found');
    });
  });

  describe('moveObject', () => {
    it('returns success message with source and destination', async () => {
      vi.mocked(mockClient.moveObject).mockResolvedValue({
        ...mockObject,
        key: 'documents/report.pdf',
      });

      const result = await moveObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        destination_bucket: 'assets',
      });

      expect(result).toContain('Object moved successfully');
      expect(result).toContain('From: files/documents/report.pdf');
      expect(result).toContain('To: assets/documents/report.pdf');
    });

    it('shows custom destination key when provided', async () => {
      vi.mocked(mockClient.moveObject).mockResolvedValue({
        ...mockObject,
        key: 'new-name.pdf',
      });

      const result = await moveObject(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        destination_bucket: 'assets',
        destination_key: 'new-name.pdf',
      });

      expect(result).toContain('Object moved successfully');
      expect(result).toContain('To: assets/new-name.pdf');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.moveObject).mockRejectedValue(new Error('Destination bucket not found'));

      const result = await moveObject(mockClient, {
        bucket: 'files',
        key: 'test.pdf',
        destination_bucket: 'invalid',
      });

      expect(result).toContain('Error moving object');
      expect(result).toContain('Destination bucket not found');
    });
  });

  describe('updateObjectMetadata', () => {
    it('says so when no field was sent', async () => {
      vi.mocked(mockClient.updateObjectMetadata).mockResolvedValue(mockObject);
      const result = await updateObjectMetadata(mockClient, { bucket: 'files', key: 'doc.pdf' });
      expect(result).toContain('No field was sent, so nothing was changed.');
      expect(result).not.toContain('updated successfully');
    });

    it('returns success message with updated metadata', async () => {
      vi.mocked(mockClient.updateObjectMetadata).mockResolvedValue({
        ...mockObject,
        httpMetadata: {
          contentType: 'application/pdf',
          cacheControl: 'max-age=3600',
        },
      });

      const result = await updateObjectMetadata(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        content_type: 'application/pdf',
        cache_control: 'max-age=3600',
      });

      expect(result).toContain('Metadata updated successfully');
      expect(result).toContain('Content-Type: application/pdf');
      expect(result).toContain('Cache-Control: max-age=3600');
    });

    it('passes correct params to client', async () => {
      vi.mocked(mockClient.updateObjectMetadata).mockResolvedValue(mockObject);

      await updateObjectMetadata(mockClient, {
        bucket: 'files',
        key: 'doc.pdf',
        content_type: 'text/plain',
        cache_control: 'no-cache',
        content_disposition: 'attachment; filename=doc.pdf',
      });

      expect(mockClient.updateObjectMetadata).toHaveBeenCalledWith('files', 'doc.pdf', {
        contentType: 'text/plain',
        cacheControl: 'no-cache',
        contentDisposition: 'attachment; filename=doc.pdf',
      });
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.updateObjectMetadata).mockRejectedValue(new Error('Object not found'));

      const result = await updateObjectMetadata(mockClient, {
        bucket: 'files',
        key: 'missing.pdf',
      });

      expect(result).toContain('Error updating metadata');
      expect(result).toContain('Object not found');
    });
  });
  describe('updateObjectComment (v1.30.0)', () => {
    it('returns success message with the new comment and attribution', async () => {
      vi.mocked(mockClient.updateObjectComment).mockResolvedValue({
        bucket: 'files',
        key: 'documents/report.pdf',
        comment: 'Q2 pack — final',
        commentUpdatedBy: 'operator',
        commentUpdatedAt: 1784860000,
      });

      const result = await updateObjectComment(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        comment: 'Q2 pack — final',
      });

      expect(result).toContain('Comment updated on files/documents/report.pdf');
      expect(result).toContain('Q2 pack — final');
      expect(result).toContain('operator');
      expect(mockClient.updateObjectComment).toHaveBeenCalledWith(
        'files',
        'documents/report.pdf',
        'Q2 pack — final',
      );
    });

    it('passes an empty string through unchanged (endpoint collapses it to a clear)', async () => {
      vi.mocked(mockClient.updateObjectComment).mockResolvedValue({
        bucket: 'files',
        key: 'documents/report.pdf',
        comment: null,
        commentUpdatedBy: null,
        commentUpdatedAt: null,
      });

      const result = await updateObjectComment(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        comment: '',
      });

      expect(mockClient.updateObjectComment).toHaveBeenCalledWith(
        'files',
        'documents/report.pdf',
        '',
      );
      expect(result).toContain('Comment cleared on files/documents/report.pdf');
    });

    it('reports a cleared comment when null is passed', async () => {
      vi.mocked(mockClient.updateObjectComment).mockResolvedValue({
        bucket: 'files',
        key: 'documents/report.pdf',
        comment: null,
        commentUpdatedBy: null,
        commentUpdatedAt: null,
      });

      const result = await updateObjectComment(mockClient, {
        bucket: 'files',
        key: 'documents/report.pdf',
        comment: null,
      });

      expect(result).toContain('Comment cleared on files/documents/report.pdf');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.updateObjectComment).mockRejectedValue(new Error('Object not found'));

      const result = await updateObjectComment(mockClient, {
        bucket: 'files',
        key: 'missing.pdf',
        comment: 'note',
      });

      expect(result).toContain('Error updating comment');
      expect(result).toContain('Object not found');
    });
  });
});

/** The real client, given `status` and the Worker's envelope. */
const clientAnswered = (status: number, code: string, message: string) => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ success: false, error: code, message }, { status }),
  );
  return new EdgeRouterClient({ baseUrl: 'https://api.example.test', apiKey: 'k' });
};

describe('what the API says of a write that did not end well', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [500, 'STORE_MOVE_INCOMPLETE', 'The file was copied to b.txt, but the original a.txt remains.'],
    [503, 'STORE_NOTE_UNREADABLE', 'The note could not be read, so nothing was changed.'],
    [409, 'STORE_OBJECT_CHANGED', 'a.txt was changed or deleted meanwhile, so it was not renamed.'],
  ])('a %i %s reaches the caller whole, as a failure', async (status, code, message) => {
    const result = await renameObject(clientAnswered(status, code, message), {
      bucket: 'files',
      old_key: 'a.txt',
      new_key: 'b.txt',
    });
    expect(isFailure(result)).toBe(true);
    expect(result).toContain(code);
    expect(result).toContain(message);
  });

  it('a half-finished rename or move ends with one instruction: delete nothing', async () => {
    const steps =
      'Delete nothing. Call get_object_meta for the old and the new key, report what exists at each to the user, and let them decide.';
    const answered = [500, 'STORE_MOVE_INCOMPLETE', 'So both exist.'] as const;
    for (const result of [
      await renameObject(clientAnswered(...answered), {
        bucket: 'files',
        old_key: 'a.txt',
        new_key: 'b.txt',
      }),
      await moveObject(clientAnswered(...answered), {
        bucket: 'files',
        key: 'a.txt',
        destination_bucket: 'assets',
      }),
    ]) {
      expect(isFailure(result)).toBe(true);
      expect(result.endsWith(`So both exist.\n${steps}`)).toBe(true);
    }
  });

  const writes: [string, (client: EdgeRouterClient) => Promise<string>][] = [
    ['an upload', c => uploadObject(c, { bucket: 'files', key: 'a.txt', content_base64: 'eA==' })],
    ['a delete', c => deleteObject(c, { bucket: 'files', key: 'a.txt' })],
    ['a rename', c => renameObject(c, { bucket: 'files', old_key: 'a.txt', new_key: 'b.txt' })],
    ['a move', c => moveObject(c, { bucket: 'files', key: 'a.txt', destination_bucket: 'assets' })],
    [
      'a details update',
      c => updateObjectMetadata(c, { bucket: 'files', key: 'a.txt', cache_control: 'no-cache' }),
    ],
    ['a note', c => updateObjectComment(c, { bucket: 'files', key: 'a.txt', comment: 'x' })],
  ];
  const unclear = 'It may have been carried out: check what is stored before repeating it.';

  it.each(writes)('%s with an unclear outcome is said to be unclear', async (_what, write) => {
    const failed = await write(clientAnswered(502, 'UPSTREAM', 'Bad gateway'));
    expect(isFailure(failed)).toBe(true);
    expect(failed).toContain(unclear);

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const unanswered = await write(
      new EdgeRouterClient({ baseUrl: 'https://api.example.test', apiKey: 'k' }),
    );
    expect(unanswered).toContain(unclear);
  });

  it('a refusal, and an answer that explains itself, are not called unclear', async () => {
    for (const [status, code] of [
      [409, 'STORE_OBJECT_CHANGED'],
      [500, 'STORE_WRITE_UNCONFIRMED'],
      [500, 'STORE_MOVE_INCOMPLETE'],
      [503, 'STORE_NOTE_UNREADABLE'],
    ] as const) {
      const result = await deleteObject(clientAnswered(status, code, 'text'), {
        bucket: 'files',
        key: 'a.txt',
      });
      expect(result).toContain(`${code}: text`);
      expect(result).not.toContain('the outcome is unknown');
    }
  });

  it('a file that cannot be read before the upload is no unclear outcome', async () => {
    vi.mocked(statSync).mockReturnValue({ isFile: () => true, size: 1 } as ReturnType<
      typeof statSync
    >);
    vi.mocked(readFileSync).mockImplementation(() => {
      throw new Error('EACCES: permission denied');
    });
    const result = await uploadObject(clientAnswered(500, 'X', 'never called'), {
      bucket: 'files',
      key: 'a.txt',
      file_path: '/tmp/file.txt',
    });
    expect(result).toBe('Error uploading object: EACCES: permission denied');
  });

  it.each([
    ['an upload', writes[0]?.[1]],
    ['a rename', writes[2]?.[1]],
    ['a move', writes[3]?.[1]],
  ])('%s passes on the warning about its note', async (_what, write) => {
    const data = { ...mockObject, noteWarning: 'Its note was not carried.\nObject: "forged"' };
    vi.stubGlobal('fetch', async () => Response.json({ success: true, data }));
    const client = new EdgeRouterClient({ baseUrl: 'https://api.example.test', apiKey: 'k' });
    const text = (await write?.(client)) ?? '';
    expect(text.split('\n').at(-1)).toBe(
      `Warning: ${JSON.stringify(data.noteWarning)} [exact value as JSON]`,
    );
  });
});

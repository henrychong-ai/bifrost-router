import type { EdgeRouterClient, Route } from '@bifrost/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callTool } from '../dispatch.js';
import {
  createRoute,
  deleteRoute,
  getRoute,
  handleTransferRoute,
  listRoutes,
  migrateRoute,
  toggleRoute,
  updateRoute,
} from './routes.js';

describe('Route tool handlers', () => {
  let mockClient: EdgeRouterClient;

  const mockRoute: Route = {
    path: '/github',
    type: 'redirect',
    target: 'https://github.com/example-user',
    statusCode: 302,
    preserveQuery: true,
    enabled: true,
    // Epoch MILLISECONDS, exactly as the KV layer stamps them — 2024-01-01T00:00:00.000Z.
    createdAt: 1704067200000,
    updatedAt: 1704067200000,
  };

  beforeEach(() => {
    mockClient = {
      listRoutes: vi.fn<EdgeRouterClient['listRoutes']>(),
      getRoute: vi.fn<EdgeRouterClient['getRoute']>(),
      createRoute: vi.fn<EdgeRouterClient['createRoute']>(),
      updateRoute: vi.fn<EdgeRouterClient['updateRoute']>(),
      deleteRoute: vi.fn<EdgeRouterClient['deleteRoute']>(),
      toggleRoute: vi.fn<EdgeRouterClient['toggleRoute']>(),
    } as unknown as EdgeRouterClient;
  });

  describe('listRoutes', () => {
    it('returns formatted route list', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([mockRoute]);

      const result = await listRoutes(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Routes for links.example.com');
      expect(result).toContain('/github');
      expect(result).toContain('redirect');
      expect(mockClient.listRoutes).toHaveBeenCalledWith('links.example.com', undefined);
    });

    it('marks a record that cannot be read, with the one thing to do', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([
        mockRoute,
        { domain: 'links.example.com', path: '/broken', invalid: true },
      ]);

      const result = await listRoutes(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('/github');
      expect(result).toContain(
        '2. /broken — UNREADABLE RECORD: stored in a shape that cannot be read; never served. Delete it with delete_route (recover_invalid: true, this exact path) and create it again.',
      );
    });

    it('sends exactly the domain it is given', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([]);

      await listRoutes(mockClient, { domain: 'example.com' });

      expect(mockClient.listRoutes).toHaveBeenCalledWith('example.com', undefined);
    });

    it('passes search parameter to client', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([mockRoute]);

      const result = await listRoutes(mockClient, {
        domain: 'links.example.com',
        search: 'github',
      });

      expect(mockClient.listRoutes).toHaveBeenCalledWith('links.example.com', 'github');
      expect(result).toContain('search: "github"');
    });

    it('returns error message when no domain specified, and calls nothing', async () => {
      const result = await listRoutes(mockClient, {});

      expect(result).toContain('No domain specified');
      expect(mockClient.listRoutes).not.toHaveBeenCalled();
    });

    it('returns message for empty route list', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([]);

      const result = await listRoutes(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('No routes configured');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.listRoutes).mockRejectedValue(new Error('Network error'));

      const result = await listRoutes(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Error listing routes');
      expect(result).toContain('Network error');
    });
  });

  describe('link-preview fields (v1.48.0)', () => {
    const previewRoute: Route = {
      path: '/briefing',
      type: 'r2',
      target: 'docs/briefing.pdf',
      bucket: 'files',
      enabled: true,
      previewTitle: 'Quarterly briefing',
      previewDescription: 'Facts and figures',
      previewImageBucket: 'assets',
      previewImageKey: 'previews/card.png',
      previewImageWidth: 1200,
      previewImageHeight: 630,
      previewVideoWidth: 1920,
      previewVideoHeight: 1080,
      createdAt: 1704067200000,
      updatedAt: 1704067200000,
    };

    it('the list marks a route with a preview, with its title', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([previewRoute, mockRoute]);
      const result = await listRoutes(mockClient, { domain: 'links.example.com' });
      expect(result).toContain('docs/briefing.pdf [link preview: Quarterly briefing]');
      expect(result).not.toContain('example-user [link preview');
    });

    it('the details name every preview part, the measured size included', async () => {
      vi.mocked(mockClient.getRoute).mockResolvedValue(previewRoute);
      const result = await getRoute(mockClient, { path: '/briefing', domain: 'links.example.com' });
      expect(result).toContain('Preview Title: Quarterly briefing');
      expect(result).toContain('Preview Description: Facts and figures');
      expect(result).toContain('Preview Image: assets/previews/card.png (1200 x 630)');
      expect(result).toContain('Preview Video Size: 1920 x 1080');
    });

    it('names a picture of the file on an automatic card, which has no title', async () => {
      const { previewTitle: _title, previewDescription: _text, ...pictured } = previewRoute;
      vi.mocked(mockClient.getRoute).mockResolvedValue(pictured);
      const result = await getRoute(mockClient, { path: '/briefing', domain: 'links.example.com' });
      expect(result).toContain('Preview Image: assets/previews/card.png (1200 x 630)');
      expect(result).not.toContain('Preview Title');
    });

    it('the choice of no card is sent by both tools, and shown', async () => {
      const plain = { ...previewRoute, previewTitle: undefined, previewMode: 'none' };
      vi.mocked(mockClient.createRoute).mockResolvedValue(plain);
      vi.mocked(mockClient.updateRoute).mockResolvedValue(plain);
      vi.mocked(mockClient.listRoutes).mockResolvedValue([plain, mockRoute]);
      const at = { path: '/briefing', domain: 'links.example.com' };
      const created = await createRoute(mockClient, {
        ...at,
        type: 'r2',
        target: 'docs/briefing.pdf',
        previewMode: 'none',
      });
      expect(vi.mocked(mockClient.createRoute).mock.calls[0]?.[0]).toMatchObject({
        previewMode: 'none',
      });
      expect(created).toContain('Preview Mode: none');
      expect(created).not.toContain('Preview Title');
      await updateRoute(mockClient, { ...at, previewMode: '' });
      expect(vi.mocked(mockClient.updateRoute).mock.calls[0]?.[1]).toMatchObject({
        previewMode: '',
      });
      const list = await listRoutes(mockClient, { domain: 'links.example.com' });
      expect(list).toContain('docs/briefing.pdf [preview mode: none]');
      expect(list.match(/preview mode/g)).toHaveLength(1);
    });

    it('create and update forward every preview field by name', async () => {
      vi.mocked(mockClient.createRoute).mockResolvedValue(previewRoute);
      vi.mocked(mockClient.updateRoute).mockResolvedValue(previewRoute);
      const fields = {
        previewTitle: 'T',
        previewDescription: 'D',
        previewImageBucket: 'assets',
        previewImageKey: 'previews/card.png',
        previewVideoWidth: 640,
        previewVideoHeight: 360,
      };
      await createRoute(mockClient, {
        path: '/briefing',
        type: 'r2',
        target: 'docs/briefing.pdf',
        domain: 'links.example.com',
        ...fields,
      });
      expect(vi.mocked(mockClient.createRoute).mock.calls[0]?.[0]).toMatchObject(fields);
      await updateRoute(mockClient, {
        path: '/briefing',
        domain: 'links.example.com',
        previewTitle: '',
        previewVideoWidth: null,
        previewVideoHeight: null,
      });
      expect(vi.mocked(mockClient.updateRoute).mock.calls[0]?.[1]).toMatchObject({
        previewTitle: '',
        previewVideoWidth: null,
        previewVideoHeight: null,
      });
    });
  });

  describe('getRoute', () => {
    it('returns formatted route details', async () => {
      vi.mocked(mockClient.getRoute).mockResolvedValue(mockRoute);

      const result = await getRoute(mockClient, { path: '/github', domain: 'links.example.com' });

      expect(result).toContain('Route: /github');
      expect(result).toContain('Domain: links.example.com');
      expect(result).toContain('Type: redirect');
      expect(result).toContain('Target: https://github.com/example-user');
      // Route timestamps are epoch milliseconds: rendering them as seconds
      // (a stray * 1000) pushed every date into the year 58000.
      expect(result).toContain('Created: 2024-01-01T00:00:00.000Z');
      expect(result).toContain('Updated: 2024-01-01T00:00:00.000Z');
    });

    // The fixed-literal assertions above could, in principle, be reverted as a
    // pair — fixture back to seconds, expected string back to a 1970 date — and
    // still pass. This one cannot be: the fixture is stamped from the live
    // clock, and the rendered year is checked against the real current year.
    it('renders a route stamped from the live clock in the current year', async () => {
      const now = Date.now();
      vi.mocked(mockClient.getRoute).mockResolvedValue({
        ...mockRoute,
        createdAt: now,
        updatedAt: now,
      });

      const result = await getRoute(mockClient, { path: '/github', domain: 'links.example.com' });

      // Pins the fixture itself: read as milliseconds it IS the current year,
      // so dividing it by 1000 to match a restored `* 1000` fails right here.
      const currentYear = new Date().getUTCFullYear();
      expect(new Date(now).getUTCFullYear()).toBe(currentYear);
      // And pins the rendering: `* 1000` on a millisecond value renders 58000.
      expect(result).toContain(`Created: ${currentYear}-`);
      expect(result).toContain(`Updated: ${currentYear}-`);
    });

    it('shows redirect-specific details', async () => {
      vi.mocked(mockClient.getRoute).mockResolvedValue(mockRoute);

      const result = await getRoute(mockClient, { path: '/github', domain: 'links.example.com' });

      expect(result).toContain('Status Code: 302');
      expect(result).toContain('Preserve Query: Yes');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getRoute).mockRejectedValue(new Error('Not found'));

      const result = await getRoute(mockClient, { path: '/notfound', domain: 'links.example.com' });

      expect(result).toContain('Error getting route');
      expect(result).toContain('Not found');
    });
  });

  describe('createRoute', () => {
    it('returns success message with route details', async () => {
      vi.mocked(mockClient.createRoute).mockResolvedValue(mockRoute);

      const result = await createRoute(mockClient, {
        path: '/github',
        type: 'redirect',
        target: 'https://github.com/example-user',
        statusCode: 302,
        domain: 'links.example.com',
      });

      expect(result).toContain('Route created successfully');
      expect(result).toContain('Route: /github');
    });

    it('passes all parameters to client', async () => {
      vi.mocked(mockClient.createRoute).mockResolvedValue(mockRoute);

      await createRoute(mockClient, {
        path: '/test',
        type: 'redirect',
        target: 'https://example.com',
        statusCode: 301,
        preserveQuery: false,
        cacheControl: 'max-age=3600',
        domain: 'links.example.com',
      });

      expect(mockClient.createRoute).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/test',
          type: 'redirect',
          target: 'https://example.com',
          statusCode: 301,
          preserveQuery: false,
          cacheControl: 'max-age=3600',
        }),
        'links.example.com',
        // No acknowledgement was passed, so none is forwarded.
        { acknowledgeCredentialTarget: undefined },
      );
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.createRoute).mockRejectedValue(new Error('Route already exists'));

      const result = await createRoute(mockClient, {
        path: '/github',
        type: 'redirect',
        target: 'https://example.com',
        domain: 'links.example.com',
      });

      expect(result).toContain('Error creating route');
      expect(result).toContain('Route already exists');
    });
  });

  describe('updateRoute', () => {
    it('returns success message with updated details', async () => {
      const updatedRoute = {
        ...mockRoute,
        target: 'https://github.com/updated',
      };
      vi.mocked(mockClient.updateRoute).mockResolvedValue(updatedRoute);

      const result = await updateRoute(mockClient, {
        path: '/github',
        target: 'https://github.com/updated',
        domain: 'links.example.com',
      });

      expect(result).toContain('Route updated successfully');
      expect(result).toContain('https://github.com/updated');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.updateRoute).mockRejectedValue(new Error('Route not found'));

      const result = await updateRoute(mockClient, {
        path: '/notfound',
        target: 'https://example.com',
        domain: 'links.example.com',
      });

      expect(result).toContain('Error updating route');
      expect(result).toContain('Route not found');
    });
  });

  describe('link gallery', () => {
    const domain = 'links.example.com';
    const gallery = {
      showInGallery: true,
      galleryTitle: 'Speaker pack',
      galleryDescription: 'Biography and photos',
      galleryGroup: 'brochures' as const,
      galleryKind: 'pdf' as const,
      galleryFeatured: true,
    };

    // The tools list the fields they forward one by one, so a missed one
    // would be dropped silently
    it('forwards and shows every gallery field, new and changed', async () => {
      const answer = { ...mockRoute, ...gallery };
      vi.mocked(mockClient.createRoute).mockResolvedValue(answer);
      vi.mocked(mockClient.updateRoute).mockResolvedValue(answer);
      const plain = {
        path: '/pack',
        type: 'redirect' as const,
        target: 'https://example.com/',
        domain,
      };
      const created = await createRoute(mockClient, { ...plain, ...gallery });
      expect(mockClient.createRoute).toHaveBeenLastCalledWith(
        expect.objectContaining(gallery),
        domain,
        expect.anything(),
      );
      expect(created).toContain(
        [
          'In Gallery: Yes',
          'Gallery Title: Speaker pack',
          'Gallery Description: Biography and photos',
          'Gallery Group: brochures',
          'Gallery Kind: pdf',
          'Gallery Featured: Yes',
        ].join('\n'),
      );
      const off = {
        ...gallery,
        showInGallery: false,
        galleryDescription: '',
        galleryGroup: '' as const,
      };
      await updateRoute(mockClient, { path: '/pack', domain, ...off });
      expect(mockClient.updateRoute).toHaveBeenLastCalledWith(
        '/pack',
        expect.objectContaining(off),
        domain,
        expect.anything(),
      );
    });

    it('marks a listed route in the list, and says nothing of a route without the fields', async () => {
      vi.mocked(mockClient.listRoutes).mockResolvedValue([{ ...mockRoute, ...gallery }, mockRoute]);
      const lines = (await listRoutes(mockClient, { domain })).split('\n');
      expect(lines.filter(line => line.includes('[in gallery: Speaker pack]'))).toHaveLength(1);
      vi.mocked(mockClient.getRoute).mockResolvedValue(mockRoute);
      const details = await getRoute(mockClient, { path: '/pack', domain });
      expect(details).not.toContain('Gallery');
    });

    it('passes on that the gallery entry follows later', async () => {
      const args = { path: '/github', domain };
      vi.mocked(mockClient.deleteRoute).mockResolvedValue({ galleryNote: 'Follows later.' });
      expect(await deleteRoute(mockClient, args)).toMatch(/deleted[^]*Note: Follows later\.$/);
      vi.mocked(mockClient.toggleRoute).mockResolvedValue({
        ...mockRoute,
        enabled: false,
        galleryNote: 'Follows later.',
      });
      expect(await toggleRoute(mockClient, { ...args, enabled: false })).toContain(
        'Note: Follows later.',
      );
    });
  });

  describe('deleteRoute', () => {
    it('returns success message', async () => {
      vi.mocked(mockClient.deleteRoute).mockResolvedValue({});

      const result = await deleteRoute(mockClient, {
        path: '/github',
        domain: 'links.example.com',
      });

      expect(result).toContain('deleted successfully');
      expect(result).toContain('/github');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.deleteRoute).mockRejectedValue(new Error('Route not found'));

      const result = await deleteRoute(mockClient, {
        path: '/notfound',
        domain: 'links.example.com',
      });

      expect(result).toContain('Error deleting route');
      expect(result).toContain('Route not found');
    });

    it('recovers an unreadable record by its exact key with recover_invalid (v1.38.0)', async () => {
      vi.mocked(mockClient.deleteRoute).mockResolvedValue({});
      const result = await deleteRoute(mockClient, {
        path: '/p?x',
        domain: 'links.example.com',
        recover_invalid: true,
      });
      expect(result).toBe('Unreadable route record /p?x deleted from links.example.com.');
      expect(mockClient.deleteRoute).toHaveBeenCalledWith('/p?x', 'links.example.com', {
        recoverInvalid: true,
      });
    });

    // The dispatcher parses the flag (`mcpBoolean`) before the handler runs
    it('takes the string forms of recover_invalid through the dispatcher', async () => {
      vi.mocked(mockClient.deleteRoute).mockResolvedValue({});
      for (const recover of ['true', 'yes']) {
        expect(
          await callTool(mockClient, 'delete_route', {
            path: '/p?x',
            domain: 'links.example.com',
            recover_invalid: recover,
          }),
        ).toBe('Unreadable route record /p?x deleted from links.example.com.');
      }
      expect(mockClient.deleteRoute).toHaveBeenCalledTimes(2);
    });

    it('refuses a recover_invalid it does not recognise, deleting nothing', async () => {
      const result = await callTool(mockClient, 'delete_route', {
        path: '/p?x',
        domain: 'links.example.com',
        recover_invalid: 'maybe',
      });
      expect(result).toMatch(/^Error: invalid arguments for delete_route: recover_invalid: /);
      expect(mockClient.deleteRoute).not.toHaveBeenCalled();
    });

    it('an ordinary delete passes no recovery', async () => {
      vi.mocked(mockClient.deleteRoute).mockResolvedValue({});
      await deleteRoute(mockClient, {
        path: '/github',
        domain: 'links.example.com',
        recover_invalid: false,
      });
      expect(mockClient.deleteRoute).toHaveBeenCalledWith('/github', 'links.example.com', {});
    });
  });

  // A time that cannot be printed made a change that was applied a failure
  it.each<[string, object]>([
    ['has no times', { createdAt: undefined, updatedAt: undefined }],
    ['has times that are none', { createdAt: Number.MAX_VALUE, updatedAt: null }],
  ])('answers every change of a link that %s as done', async (_label, times) => {
    const route = { ...mockRoute, ...times } as Route;
    const client = Object.fromEntries(
      [
        'getRoute',
        'createRoute',
        'updateRoute',
        'toggleRoute',
        'migrateRoute',
        'transferRoute',
      ].map(method => [method, vi.fn<() => Promise<Route>>().mockResolvedValue(route)]),
    ) as unknown as EdgeRouterClient;
    const { path, target } = route;
    const domain = 'links.example.com';
    for (const text of [
      await getRoute(client, { path, domain }),
      await createRoute(client, { path, domain, type: 'redirect', target }),
      await updateRoute(client, { path, domain, target }),
      await toggleRoute(client, { path, domain, enabled: false }),
      await migrateRoute(client, { oldPath: '/old', newPath: path, domain }),
      await handleTransferRoute(client, {
        path,
        from_domain: 'example.com',
        to_domain: domain,
      }),
    ]) {
      expect(text).not.toMatch(/^Error/);
      expect(text).toContain('\nCreated: Unknown\nUpdated: Unknown');
    }
  });

  it('prints each time of a link beside its own name', async () => {
    const [first, later] = [Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 2)];
    for (const [createdAt, updatedAt, text] of [
      [first, undefined, 'Created: 2026-01-01T00:00:00.000Z\nUpdated: Unknown'],
      [undefined, later, 'Created: Unknown\nUpdated: 2026-01-02T00:00:00.000Z'],
    ] as const) {
      const route = { ...mockRoute, createdAt, updatedAt } as Route;
      vi.mocked(mockClient.getRoute).mockResolvedValue(route);
      expect(await getRoute(mockClient, { path: '/x', domain: 'links.example.com' })).toContain(
        text,
      );
    }
  });

  // The API does not check this field, so anything can be under it
  it('answers a change of a link as done whose note cannot become a text', async () => {
    const route = { ...mockRoute, galleryNote: { toString: 'x' } } as unknown as Route;
    vi.mocked(mockClient.updateRoute).mockResolvedValue(route);
    const text = await updateRoute(mockClient, { path: '/x', domain: 'links.example.com' });
    expect(text).toContain('\nNote: [object Object]');
  });

  describe('toggleRoute', () => {
    it('returns success message for enabling route', async () => {
      const enabledRoute = { ...mockRoute, enabled: true };
      vi.mocked(mockClient.toggleRoute).mockResolvedValue(enabledRoute);

      const result = await toggleRoute(mockClient, {
        path: '/github',
        enabled: true,
        domain: 'links.example.com',
      });

      expect(result).toContain('enabled successfully');
      expect(result).toContain('/github');
    });

    it('returns success message for disabling route', async () => {
      const disabledRoute = { ...mockRoute, enabled: false };
      vi.mocked(mockClient.toggleRoute).mockResolvedValue(disabledRoute);

      const result = await toggleRoute(mockClient, {
        path: '/github',
        enabled: false,
        domain: 'links.example.com',
      });

      expect(result).toContain('disabled successfully');
      expect(result).toContain('/github');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.toggleRoute).mockRejectedValue(new Error('Route not found'));

      const result = await toggleRoute(mockClient, {
        path: '/notfound',
        enabled: true,
        domain: 'links.example.com',
      });

      expect(result).toContain('Error toggling route');
      expect(result).toContain('Route not found');
    });
  });
});

/**
 * Both flags may arrive stringified; the dispatcher parses them with the
 * shared schema (`mcpBoolean`) before a handler runs (v1.38.0).
 */
describe('credential-target acknowledgement and enabled parsing', () => {
  let mockClient: EdgeRouterClient;

  const mockRoute: Route = {
    path: '/github',
    type: 'redirect',
    target: 'https://github.com/example-user',
    statusCode: 302,
    preserveQuery: true,
    enabled: true,
    createdAt: 1704067200000,
    updatedAt: 1704067200000,
  };

  beforeEach(() => {
    mockClient = {
      createRoute: vi.fn<EdgeRouterClient['createRoute']>().mockResolvedValue(mockRoute),
      updateRoute: vi.fn<EdgeRouterClient['updateRoute']>().mockResolvedValue(mockRoute),
      toggleRoute: vi.fn<EdgeRouterClient['toggleRoute']>().mockResolvedValue(mockRoute),
      transferRoute: vi.fn<EdgeRouterClient['transferRoute']>().mockResolvedValue(mockRoute),
    } as unknown as EdgeRouterClient;
  });

  const createArgs = {
    path: '/cred',
    type: 'redirect' as const,
    target: 'https://app.example/cb?token=LIVE',
    domain: 'links.example.com',
  };

  it('create_route forwards a real boolean and a stringified one alike', async () => {
    await callTool(mockClient, 'create_route', {
      ...createArgs,
      acknowledgeCredentialTarget: true,
    });
    expect(vi.mocked(mockClient.createRoute).mock.calls[0][2]).toEqual({
      acknowledgeCredentialTarget: true,
    });

    await callTool(mockClient, 'create_route', {
      ...createArgs,
      acknowledgeCredentialTarget: 'true',
    });
    expect(vi.mocked(mockClient.createRoute).mock.calls[1][2]).toEqual({
      acknowledgeCredentialTarget: true,
    });
  });

  it('an absent flag stays absent, and an unrecognised one is refused', async () => {
    await callTool(mockClient, 'create_route', createArgs);
    expect(vi.mocked(mockClient.createRoute).mock.calls[0][2]).toEqual({
      acknowledgeCredentialTarget: undefined,
    });

    // Never coerced to `true` by truthiness: refused, nothing sent
    const result = await callTool(mockClient, 'create_route', {
      ...createArgs,
      acknowledgeCredentialTarget: 'maybe',
    });
    expect(result).toMatch(
      /^Error: invalid arguments for create_route: acknowledgeCredentialTarget: /,
    );
    expect(mockClient.createRoute).toHaveBeenCalledTimes(1);
  });

  it('update_route and transfer_route forward the flag too', async () => {
    await callTool(mockClient, 'update_route', {
      path: '/cred',
      domain: 'links.example.com',
      acknowledgeCredentialTarget: 'yes',
    });
    expect(vi.mocked(mockClient.updateRoute).mock.calls[0][3]).toEqual({
      acknowledgeCredentialTarget: true,
    });

    await handleTransferRoute(mockClient, {
      path: '/cred',
      from_domain: 'links.example.com',
      to_domain: 'secondary.example.net',
      acknowledgeCredentialTarget: true,
    });
    expect(vi.mocked(mockClient.transferRoute).mock.calls[0][3]).toEqual({
      acknowledgeCredentialTarget: true,
    });
  });

  it('toggle_route treats the string "false" as DISABLE, not enable', async () => {
    const result = await callTool(mockClient, 'toggle_route', {
      path: '/cred',
      enabled: 'false',
      domain: 'links.example.com',
    });

    expect(vi.mocked(mockClient.toggleRoute).mock.calls[0][1]).toBe(false);
    expect(result).toContain('disabled');
  });

  it('toggle_route REFUSES an unrecognised enabled value and changes nothing', async () => {
    for (const value of ['off', 'disabled', 'n']) {
      const result = await callTool(mockClient, 'toggle_route', {
        path: '/cred',
        enabled: value,
        domain: 'links.example.com',
      });

      expect(result).toMatch(/^Error: invalid arguments for toggle_route: enabled: /);
    }
    expect(mockClient.toggleRoute).not.toHaveBeenCalled();
  });
});

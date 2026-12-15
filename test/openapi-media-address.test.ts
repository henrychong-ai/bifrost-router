/* oxlint-disable import/default -- Vite ?raw imports return source text */
/**
 * The hand-maintained OpenAPI spec carries the film-streaming contract
 * (v1.49.0). API Shield validates
 * requests against it: an operation or a query parameter it does not declare
 * is a validation failure (logged only while the zone's mitigation is `none`,
 * refused in block mode), so the `media` parameter and the issuing operation
 * must be in the uploaded schema before the dashboard plays a film.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import openapiSource from '../openapi/bifrost-api.yaml?raw';
import { MEDIA_TOKEN_PARAM } from '../src/utils/media-address';

interface Parameter {
  $ref?: string;
  name?: string;
  in?: string;
}
interface Operation {
  parameters?: Parameter[];
  responses: Record<string, unknown>;
  requestBody?: { content: Record<string, { schema: { required?: string[] } }> };
}
const spec = parse(openapiSource) as {
  paths: Record<string, Record<string, Operation>>;
  components: { parameters: Record<string, Parameter & { schema: Record<string, unknown> }> };
};

function resolve(parameter: Parameter): Parameter {
  const name = parameter.$ref?.replace('#/components/parameters/', '');
  return name ? (spec.components.parameters[name] ?? parameter) : parameter;
}

describe('OpenAPI: film streaming (v1.49.0)', () => {
  it('declares the media parameter, Range and If-Range on the download', () => {
    const download = spec.paths['/api/storage/{bucket}/objects/{key}']?.['get'];
    expect(download).toBeDefined();
    const parameters = (download?.parameters ?? []).map(resolve);
    const media = parameters.find(p => p.name === MEDIA_TOKEN_PARAM);
    expect(media?.in).toBe('query');
    expect(spec.components.parameters['MediaAddressQuery']?.schema).toEqual({
      type: 'string',
      maxLength: 512,
      pattern: '^[A-Za-z0-9._-]+$',
    });
    expect(parameters.filter(p => p.in === 'header').map(p => p.name)).toEqual([
      'Range',
      'If-Range',
    ]);
    expect(Object.keys(download?.responses ?? {}).toSorted()).toEqual([
      '200',
      '206',
      '400',
      '403',
      '404',
      '416',
      '503',
    ]);
  });

  it('declares HEAD on the download with the media parameter and no answer body', () => {
    const head = spec.paths['/api/storage/{bucket}/objects/{key}']?.['head'];
    expect(head).toBeDefined();
    const parameters = (head?.parameters ?? []).map(resolve);
    expect(parameters.find(p => p.name === MEDIA_TOKEN_PARAM)?.in).toBe('query');
    expect(Object.keys(head?.responses ?? {}).toSorted()).toEqual([
      '200',
      '400',
      '403',
      '404',
      '503',
    ]);
    for (const answer of Object.values(head?.responses ?? {})) {
      expect((answer as { content?: unknown }).content).toBeUndefined();
    }
  });

  it('an issued address with folders in its key is the download operation, for GET and HEAD', () => {
    // Issued addresses keep the key's `/` literal (the dashboard gate refuses
    // `%2F`), so `{key}` spans segments, as the Worker's `:key{.+}` route does
    const address = `/api/storage/files/objects/films/a%20b/c.mp4`;
    const matching = Object.keys(spec.paths).filter(template =>
      new RegExp(
        `^${template
          .replace('{bucket}', '[^/]+')
          .replace('{key}', '.+')
          .replace(/\{[^}]+\}/g, '[^/]+')}$`,
      ).test(address),
    );
    expect(matching).toEqual(['/api/storage/{bucket}/objects/{key}']);
    for (const method of ['get', 'head']) {
      const operation = spec.paths['/api/storage/{bucket}/objects/{key}']?.[method];
      expect((operation?.parameters ?? []).map(resolve).map(p => p.name)).toContain(
        MEDIA_TOKEN_PARAM,
      );
    }
  });

  it('declares the issuing operation with its JSON body', () => {
    const issue = spec.paths['/api/storage/{bucket}/media-address']?.['post'];
    expect(issue).toBeDefined();
    expect(issue?.requestBody?.content['application/json']?.schema.required).toEqual(['key']);
    expect(Object.keys(issue?.responses ?? {}).toSorted()).toEqual([
      '200',
      '400',
      '404',
      '413',
      '503',
    ]);
  });
});

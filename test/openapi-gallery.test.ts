/**
 * The hand-maintained OpenAPI document states what the link galleries take: API
 * Shield checks requests against it, so a value it does not know would be
 * refused at the edge.
 */
import {
  AuditActionSchema,
  GALLERY_DESCRIPTION_MAX_LENGTH,
  GALLERY_FIELDS,
  GALLERY_GROUPS,
  GALLERY_KINDS,
  GALLERY_SETTINGS_OFF,
  GALLERY_TITLE_MAX_LENGTH,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import openapiSource from '../openapi/bifrost-api.yaml?raw';

interface Schema {
  type?: string;
  enum?: string[];
  maxLength?: number;
  properties?: Record<string, Schema>;
  items?: Schema;
}
const document = parse(openapiSource) as {
  paths: Record<string, Record<string, unknown>>;
  components: {
    schemas: Record<string, Schema>;
    parameters: Record<string, { schema: Schema }>;
  };
};
const { schemas, parameters } = document.components;

describe('OpenAPI: link galleries', () => {
  it.each(['CreateRouteInput', 'UpdateRouteInput'])(
    '%s takes every gallery field, within the same limits',
    name => {
      const fields = schemas[name]?.properties ?? {};
      expect(Object.keys(fields).filter(field => /gallery/i.test(field))).toEqual([
        ...GALLERY_FIELDS,
      ]);
      expect(fields['galleryTitle']?.maxLength).toBe(GALLERY_TITLE_MAX_LENGTH);
      expect(fields['galleryDescription']?.maxLength).toBe(GALLERY_DESCRIPTION_MAX_LENGTH);
      expect(fields['galleryGroup']?.enum).toEqual(['', ...GALLERY_GROUPS]);
      expect(fields['galleryKind']?.enum).toEqual(['', ...GALLERY_KINDS]);
    },
  );

  it('answers a route with its gallery fields', () => {
    expect(Object.keys(schemas['RouteConfig']?.properties ?? {})).toEqual(
      expect.arrayContaining([...GALLERY_FIELDS, 'galleryNote']),
    );
  });

  it('has the three operations and exactly the switches there are', () => {
    expect(Object.keys(document.paths['/api/gallery'] ?? {})).toEqual(['get']);
    expect(Object.keys(document.paths['/api/gallery/preview'] ?? {})).toEqual(['get']);
    expect(Object.keys(document.paths['/api/gallery/settings'] ?? {})).toEqual(['put']);
    expect(Object.keys(schemas['GallerySettings']?.properties ?? {})).toEqual(
      Object.keys(GALLERY_SETTINGS_OFF),
    );
    const link = schemas['Gallery']?.properties?.['links']?.items?.properties;
    expect(link?.['group']?.enum).toEqual([...GALLERY_GROUPS]);
    expect(link?.['kind']?.enum).toEqual([...GALLERY_KINDS]);
  });

  it('filters the audit log by every action, the switches included', () => {
    expect(parameters['ActionQuery']?.schema.enum?.toSorted()).toEqual(
      [...AuditActionSchema.options].toSorted(),
    );
  });
});

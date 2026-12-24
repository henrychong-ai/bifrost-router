/**
 * The hand-maintained OpenAPI document states what the pictures of files take: API
 * Shield checks requests against it, so an operation or a field it does not know would
 * be refused at the edge.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import openapiSource from '../openapi/bifrost-api.yaml?raw';

interface Operation {
  responses: Record<string, unknown>;
  requestBody?: {
    content: Record<string, { schema: { required?: string[]; properties?: object } }>;
  };
}
const { paths } = parse(openapiSource) as { paths: Record<string, Record<string, Operation>> };

describe('OpenAPI: pictures of files', () => {
  it('has the list of the pictures that are left', () => {
    expect(paths['/api/storage/pictures-left']?.['get']?.responses).toHaveProperty('200');
  });

  it('an upload can name the file of a picture, and need not', () => {
    const upload = paths['/api/storage/{bucket}/upload']?.['post'];
    const schema = upload?.requestBody?.content['multipart/form-data']?.schema;
    expect(schema?.properties).toHaveProperty('pictureOf');
    expect(schema?.required).toEqual(['file', 'key']);
    expect(Object.keys(upload?.responses ?? {})).toEqual(expect.arrayContaining(['409', '503']));
  });
});

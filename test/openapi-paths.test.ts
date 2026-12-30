/**
 * The hand-maintained OpenAPI document names every operation of the Admin API, and none
 * that is not there: README.md sends its readers to it. HEAD and the pattern of a
 * parameter are not compared.
 */
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import openapiSource from '../openapi/bifrost-api.yaml?raw';
import { adminRoutes } from '../src/routes/admin';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

it('OpenAPI: the operations are those of the Admin API', () => {
  const served = adminRoutes.routes
    .filter(({ method }) => METHODS.includes(method))
    // `/meta/:key{.+}` is `/meta/{key}` there
    .map(({ method, path }) => `${method} /api${path.replace(/:(\w+)(?:\{[^}]*\})?/g, '{$1}')}`);
  const { paths } = parse(openapiSource) as { paths: Record<string, Record<string, unknown>> };
  const described = Object.entries(paths).flatMap(([path, operations]) =>
    Object.keys(operations)
      // A HEAD request is answered by the route of its GET
      .filter(method => path.startsWith('/api/') && METHODS.includes(method.toUpperCase()))
      .map(method => `${method.toUpperCase()} ${path}`),
  );
  expect(described.toSorted()).toEqual([...new Set(served)].toSorted());
});

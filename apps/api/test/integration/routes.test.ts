import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCESS_KEY, SKIP_CSRF_KEY, type AccessRule } from '../../src/access/decorators.js';
import { startTestApp, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

interface Route {
  name: string;
  path: string;
  rule: AccessRule | undefined;
  skipCsrf: boolean;
}

function routes(): Route[] {
  const reflector = new Reflector();
  const found: Route[] = [];
  for (const module of t.app.get(ModulesContainer).values()) {
    for (const { metatype, instance } of module.controllers.values()) {
      if (!metatype || !instance) continue;
      const prototype = Object.getPrototypeOf(instance) as Record<string, unknown>;
      const base = Reflect.getMetadata(PATH_METADATA, metatype) as string;
      for (const key of Object.getOwnPropertyNames(prototype)) {
        const handler = Object.getOwnPropertyDescriptor(prototype, key)?.value as unknown;
        if (key === 'constructor' || typeof handler !== 'function') continue;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (path === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        found.push({
          name: `${method} ${[base, path].filter((p) => p && p !== '/').join('/')}`,
          path: `/${base}/${path}`,
          rule: reflector.getAllAndOverride(ACCESS_KEY, [handler, metatype]),
          skipCsrf: Boolean(reflector.getAllAndOverride(SKIP_CSRF_KEY, [handler, metatype])),
        });
      }
    }
  }
  return found;
}

describe('every route', () => {
  it('is found', () => {
    expect(routes().map((r) => r.name)).toEqual(
      expect.arrayContaining([
        'GET health',
        'POST auth/login',
        'GET weddings/:weddingId',
        'POST internal/browser-reports',
      ]),
    );
  });

  it('declares who may call it', () => {
    expect(
      routes()
        .filter((r) => !r.rule)
        .map((r) => r.name),
    ).toEqual([]);
  });

  it('has the path parameter its access rule reads', () => {
    const param = { wedding: ':weddingId', studio: ':studioId', guest: ':publicId' } as const;
    const wrong = routes().filter(({ rule, path }) => {
      const needed = rule && rule.kind in param ? param[rule.kind as keyof typeof param] : null;
      return needed !== null && !path.includes(needed);
    });
    expect(wrong.map((r) => r.name)).toEqual([]);
  });

  it('skips the origin check only where a signature authorizes the call', () => {
    expect(
      routes()
        .filter((r) => r.skipCsrf)
        .map((r) => r.name)
        .sort(),
    ).toEqual(['POST billing/webhooks/:provider', 'POST public/unsubscribe/:token']);
  });
});

/**
 * GET / HEAD /api/media/:file
 * Streams uploaded images & videos from D1 `media_files` + `media_chunks`
 * with full HTTP 206 Partial Content `Range` support for HTML5 `<video>`.
 */

import {
  ensureMediaTables,
  extractMediaId,
  parseByteRange,
  toUint8Array,
} from '../../lib/media.js';

export async function onRequestGet({ request, env, params }) {
  return handleMediaRequest(request, env, params, false);
}

export async function onRequestHead({ request, env, params }) {
  return handleMediaRequest(request, env, params, true);
}

async function handleMediaRequest(request, env, params, isHead) {
  if (!env || !env.DB) {
    return new Response('Media storage unavailable', { status: 503 });
  }
  const id = extractMediaId(params && params.file);
  if (!id) {
    return new Response('Not found', { status: 404 });
  }

  await ensureMediaTables(env.DB);
  const file = await env.DB.prepare(
    "SELECT id, filename, kind, mime_type, ext, size_bytes, chunk_size, chunk_count FROM media_files WHERE id = ? AND status = 'ready'"
  ).bind(id).first();

  if (!file) {
    return new Response('Media not found', { status: 404 });
  }

  const total = Number(file.size_bytes) || 0;
  const chunkSize = Math.max(1, Number(file.chunk_size) || 262144);
  const rangeHeader = request.headers.get('Range');

  let start = 0;
  let end = Math.max(0, total - 1);
  let status = 200;

  if (rangeHeader && total > 0) {
    const parsed = parseByteRange(rangeHeader, total);
    if (!parsed || parsed.invalid) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    start = parsed.start;
    end = parsed.end;
    status = 206;
  }

  const length = total === 0 ? 0 : (end - start + 1);
  const headers = new Headers({
    'Content-Type': file.mime_type || 'application/octet-stream',
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Content-Disposition': `inline; filename="${String(file.filename || id).replace(/["\\/\r\n]/g, '_')}"`,
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  if (status === 206) {
    headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
  }

  if (isHead || total === 0) {
    return new Response(null, { status, headers });
  }

  const firstChunk = Math.floor(start / chunkSize);
  const lastChunk = Math.floor(end / chunkSize);

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for (let ci = firstChunk; ci <= lastChunk; ci++) {
          const row = await env.DB.prepare(
            'SELECT data FROM media_chunks WHERE media_id = ? AND chunk_index = ?'
          ).bind(id, ci).first();

          if (!row || !row.data) {
            controller.error(new Error(`Missing media chunk ${ci} for ${id}`));
            return;
          }
          const bytes = toUint8Array(row.data);
          const chunkByteStart = ci * chunkSize;
          const sliceStart = Math.max(0, start - chunkByteStart);
          const sliceEnd = Math.min(bytes.byteLength, end - chunkByteStart + 1);
          if (sliceEnd > sliceStart) {
            controller.enqueue(bytes.subarray(sliceStart, sliceEnd));
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return new Response(stream, { status, headers });
}

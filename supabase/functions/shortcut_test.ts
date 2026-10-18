import {
  hasShortcutSubscription,
  MAX_AUDIO_BYTES,
  MAX_TEXT_BYTES,
  parseCapture,
  tokenDigest,
} from "./_shared/shortcut.ts";

type Handler = (request: Request) => Promise<Response>;
const handlers: Handler[] = [];
const serve = Deno.serve;
Deno.serve = ((handler: Handler) => {
  handlers.push(handler);
  return {};
}) as typeof Deno.serve;
try {
  await import("./shortcut-tokens/index.ts");
  await import("./shortcut-capture/index.ts");
} finally {
  Deno.serve = serve;
}
const [tokens, capture] = handlers;
function assert(value: unknown, message = "Assertion failed"): asserts value {
  if (!value) throw new Error(message);
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const key = "vlt_sc_" + "a".repeat(64);
const userId = "00000000-0000-4000-8000-000000000001";
const request = (body: unknown, token = key) =>
  new Request("https://capture.test", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const sharedSafariLink =
  "https://www.dazeddigital.com/life-culture/article/70859/1/gta-6-grand-theft-auto-vi-rockstar-exclusive-deep-dive-game-unparalleled-world";

Deno.test("Safari links accept surrounding share-sheet whitespace without changing the URL", async () => {
  for (
    const url of [
      sharedSafariLink,
      ` \r\n${sharedSafariLink}\n `,
      `\u00a0${sharedSafariLink}\u00a0`,
    ]
  ) {
    const parsed = await parseCapture(request({ url }));
    assert(parsed.url === sharedSafariLink, "Safari's link was changed");
  }
});

async function withBackend(
  run: (state: ReturnType<typeof stateFor>) => Promise<void>,
) {
  const state = stateFor();
  state.credential.token_digest = await tokenDigest(key);
  const values = {
    SUPABASE_URL: "https://database.test",
    SUPABASE_ANON_KEY: "test-public",
    SUPABASE_SERVICE_ROLE_KEY: "test-secret",
  };
  const previous = Object.fromEntries(
    Object.keys(values).map((name) => [name, Deno.env.get(name)]),
  );
  for (const [name, value] of Object.entries(values)) Deno.env.set(name, value);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.pathname === "/auth/v1/user") {
      return req.headers.get("authorization") === "Bearer valid-session"
        ? json({ id: userId })
        : json({ message: "Invalid session" }, 401);
    }
    if (url.pathname === "/rest/v1/sync_entitlements") {
      assert(
        url.searchParams.get("user_id") === `eq.${userId}`,
        "Entitlements read for another account",
      );
      return json(state.entitlement);
    }
    if (url.pathname === "/rest/v1/shortcut_upload_tokens") {
      const filter = url.searchParams.get("token_digest");
      if (req.method === "GET") {
        return json(
          filter && filter !== `eq.${state.credential.token_digest}`
            ? null
            : state.credential,
        );
      }
      if (req.method === "POST") {
        state.credential = await req.json();
        return json(null, 201);
      }
      if (req.method === "PATCH") {
        Object.assign(state.credential, await req.json());
        return json(null);
      }
    }
    if (url.pathname === "/rest/v1/vault_records") {
      return json(
        state.published[0]
          ? { payload: state.published[0], deleted_at: null }
          : null,
      );
    }
    if (url.pathname.startsWith("/storage/v1/object/vault-assets/")) {
      const path = url.pathname.slice(
        "/storage/v1/object/vault-assets/".length,
      );
      assert(
        path.startsWith(`${userId}/images/shortcut-`) ||
          path.startsWith(`${userId}/audios/shortcut-`),
        "Shared file stored outside its owner's vault",
      );
      state.uploaded.push(path);
      // Deno's multipart parser drops the Storage SDK's empty-name file
      // field. Inspect the original outbound FormData before serialization.
      const upload = init?.body instanceof FormData
        ? init.body
        : await req.formData();
      const file = [...upload.values()].find((value) =>
        value instanceof File
      ) as File;
      assert(file instanceof File, "Storage upload did not contain a file");
      state.uploadedFiles.push({
        type: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
      state.onUpload();
      return json({ Key: path });
    }
    if (
      url.pathname === "/storage/v1/object/vault-assets" &&
      req.method === "DELETE"
    ) {
      state.removed.push(...(await req.json()).prefixes);
      return json([]);
    }
    if (url.pathname === "/rest/v1/rpc/publish_shortcut_capture") {
      const body = await req.json();
      if (
        state.credential.revoked_at ||
        !hasShortcutSubscription(state.entitlement)
      ) {
        return json({ code: "42501", message: "No access" }, 403);
      }
      assert(
        body.credential_digest === state.credential.token_digest,
        "Wrong owner's credential used to publish",
      );
      if (["image", "audio"].includes(body.item.type)) {
        assert(
          state.uploaded.length > 0,
          "Media record published before file upload",
        );
      }
      state.published.push(body.item);
      return json([
        {
          id: body.item.id,
          type: body.item.type,
          created_at: body.item.createdAt,
        },
      ]);
    }
    throw new Error(
      `Unexpected backend request: ${req.method} ${url.pathname}`,
    );
  };
  try {
    await run(state);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

function stateFor() {
  return {
    entitlement: {
      plan: "sync_monthly",
      status: "active",
      active_until: null as string | null,
    },
    credential: {
      user_id: userId,
      token_digest: "",
      created_at: new Date().toISOString(),
      last_used_at: null,
      revoked_at: null,
    } as Record<string, any>,
    published: [] as Record<string, any>[],
    uploaded: [] as string[],
    uploadedFiles: [] as { type: string; bytes: Uint8Array }[],
    removed: [] as string[],
    onUpload: () => {},
  };
}

Deno.test(
  "shortcut key management verifies the user, hashes secrets and allows revocation after expiry",
  async () => {
    await withBackend(async (state) => {
      assert(
        (await tokens(request({ action: "rotate" }, "forged-session")))
          .status === 401,
      );
      const response = await tokens(
        request({ action: "rotate", user_id: "another-user" }, "valid-session"),
      );
      const body = await response.json();
      assert(
        response.status === 201 && /^vlt_sc_[a-f0-9]{64}$/.test(body.token),
      );
      assert(
        state.credential.user_id === userId &&
          state.credential.token_digest === (await tokenDigest(body.token)),
      );
      assert(
        !JSON.stringify(state.credential).includes(body.token),
        "Raw key persisted",
      );
      const status = await (
        await tokens(request({ action: "status" }, "valid-session"))
      ).json();
      assert(
        !("token" in status) &&
          !JSON.stringify(status).includes(state.credential.token_digest),
      );
      state.entitlement.status = "canceled";
      assert(
        (await tokens(request({ action: "rotate" }, "valid-session")))
          .status === 403,
      );
      assert(
        (await tokens(request({ action: "revoke" }, "valid-session")))
          .status === 200,
      );
      assert(state.credential.revoked_at);
    });
  },
);

Deno.test(
  "capture denies absent/revoked keys, supporter-only accounts and inactive or expired subscriptions",
  async () => {
    await withBackend(async (state) => {
      assert(
        (await capture(request({ url: "https://example.com" }, "invalid")))
          .status === 401,
      );
      state.credential.revoked_at = new Date().toISOString();
      assert(
        (await capture(request({ url: "https://example.com" }))).status === 401,
      );
      state.credential.revoked_at = null;
      for (const plan of ["supporter", "free", "sync"]) {
        state.entitlement.plan = plan;
        assert(
          (await capture(request({ url: "https://example.com" }))).status ===
            403,
        );
      }
      state.entitlement.plan = "sync_yearly";
      state.entitlement.active_until = "2020-01-01T00:00:00Z";
      assert(
        (await capture(request({ url: "https://example.com" }))).status === 403,
      );
      assert(state.published.length === 0 && state.uploaded.length === 0);
    });
  },
);

Deno.test(
  "a shared link publishes an owner-scoped item compatible with desktop sync",
  async () => {
    await withBackend(async (state) => {
      const response = await capture(
        request({
          url: "https://example.com/article?photo=1",
          user_id: "another-user",
        }),
      );
      assert(response.status === 201);
      const item = state.published[0];
      assert(
        item.type === "link" &&
          item.content === "https://example.com/article?photo=1",
      );
      assert(
        item.createdAt === item.updatedAt &&
          item.id.startsWith("shortcut-") &&
          item.tags.length === 0 &&
          !item.pageId,
      );
      for (
        const url of [
          "javascript:alert(1)",
          "file:///etc/passwd",
          "https://user:password@example.com",
        ]
      ) {
        assert((await capture(request({ url }))).status === 400);
      }
    });
  },
);

Deno.test("the Safari article publishes as a link after harmless edge whitespace is removed", async () => {
  await withBackend(async (state) => {
    for (const url of [sharedSafariLink, `\r\n${sharedSafariLink}\u00a0`]) {
      const response = await capture(request({ url }));
      assert(
        response.status === 201,
        `Safari link rejected: ${await response.text()}`,
      );
      const item = state.published.at(-1)!;
      assert(item.type === "link" && item.content === sharedSafariLink);
    }
    assert(state.published.length === 2 && state.uploaded.length === 0);
  });
});

Deno.test("link normalization rejects ambiguous shares, interior whitespace and unsafe URLs", async () => {
  await withBackend(async (state) => {
    for (
      const url of [
        ` ${sharedSafariLink}\nhttps://example.com `,
        "https://example.com/a b",
        "https://example.com/a\nb",
        "https://example.com/a\u00a0b",
        "\0https://example.com",
        " javascript:alert(1) ",
        " file:///etc/passwd ",
        " https://user:password@example.com ",
        [sharedSafariLink],
        { url: sharedSafariLink },
      ]
    ) {
      assert(
        (await capture(request({ url }))).status === 400,
        "Unsafe link accepted",
      );
    }
    assert(state.published.length === 0 && state.uploaded.length === 0);
  });
});

function imageRequest(
  bytes = new Uint8Array([255, 216, 255, 224, 1, 2, 3, 255, 217]),
  mime = "image/jpeg",
) {
  const form = new FormData();
  form.set(
    "file",
    new File([bytes.buffer as ArrayBuffer], "iPhone photo.jpg", { type: mime }),
  );
  return new Request("https://capture.test", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
}

Deno.test(
  "photos upload before publication and failed billing recheck removes the uploaded object",
  async () => {
    await withBackend(async (state) => {
      assert((await capture(imageRequest())).status === 201);
      const item = state.published[0];
      assert(
        item.type === "image" && item.content === "",
        "Uploaded photo filenames must not become image titles",
      );
      assert(
        item.imageUrl === state.uploaded[0].slice(userId.length + 1) &&
          item.size > 0,
      );
      assert(
        (
          await capture(
            imageRequest(
              new Uint8Array([60, 115, 118, 103, 62]),
              "image/svg+xml",
            ),
          )
        ).status === 415,
      );
      state.onUpload = () => {
        state.entitlement.status = "canceled";
      };
      assert((await capture(imageRequest())).status === 403);
      assert(state.removed.length === 1 && state.published.length === 1);
    });
  },
);

Deno.test("the signed Shortcut's raw JPEG request is accepted", async () => {
  await withBackend(async (state) => {
    const response = await capture(
      new Request("https://capture.test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "content-type": "image/jpeg",
        },
        body: new Uint8Array([255, 216, 255, 224, 1, 2, 3, 255, 217]),
      }),
    );
    assert(response.status === 201);
    assert(
      state.published[0].type === "image" &&
        state.published[0].imageUrl.endsWith(".jpg"),
    );
    assert(
      state.published[0].content === "",
      "Raw JPEG uploads must start with a blank image title",
    );
  });
});

Deno.test(
  "oversized uploads and reused idempotency keys cannot create extra records",
  async () => {
    await withBackend(async (state) => {
      const large = request({ url: "https://example.com" });
      large.headers.set("Content-Length", String(11 * 1024 * 1024));
      assert((await capture(large)).status === 413);
      const first = request({ url: "https://example.com" });
      const second = request({ url: "https://example.com" });
      for (const req of [first, second]) {
        req.headers.set(
          "X-Idempotency-Key",
          "00000000-0000-4000-8000-000000000002",
        );
      }
      assert((await capture(first)).status === 201);
      assert((await capture(second)).status === 200);
      assert(state.published.length === 1);
    });
  },
);

function mp3Bytes(tagged = false): Uint8Array {
  // Two MPEG-1 Layer III frames at 128 kbps / 44.1 kHz. The ID3v2.4 tag
  // includes padding so validation must honor its synchsafe size.
  const prefix = tagged
    ? [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0]
    : [];
  const bytes = new Uint8Array(prefix.length + 417 * 2);
  bytes.set(prefix);
  for (const offset of [prefix.length, prefix.length + 417]) {
    bytes.set([0xff, 0xfb, 0x90, 0], offset);
  }
  return bytes;
}

function audioRequest(
  bytes = mp3Bytes(),
  { mime = "audio/mpeg", filename = "Shared song.mp3", multipart = false } = {},
) {
  if (multipart) {
    const form = new FormData();
    form.set(
      "file",
      new File([bytes.buffer as ArrayBuffer], filename, { type: mime }),
    );
    return new Request("https://capture.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
  }
  return new Request(
    `https://capture.test?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "content-type": mime },
      body: bytes as BodyInit,
    },
  );
}

Deno.test("MP3 files publish playable audio with original bytes and safe filenames", async () => {
  await withBackend(async (state) => {
    for (const tagged of [false, true]) {
      const bytes = mp3Bytes(tagged);
      const response = await capture(audioRequest(bytes, {
        mime: tagged ? "application/octet-stream" : "audio/mpeg",
        filename: tagged ? "../../../Music/曲 Song.mp3" : "../Shared\n song",
        multipart: tagged,
      }));
      assert(response.status === 201);
      const item = state.published.at(-1)!;
      const upload = state.uploadedFiles.at(-1)!;
      assert(
        item.type === "audio" &&
          item.imageUrl === state.uploaded.at(-1)!.slice(userId.length + 1),
      );
      assert(
        item.imageUrl.startsWith("audios/shortcut-") &&
          item.imageUrl.endsWith(".mp3"),
      );
      assert(item.content === (tagged ? "曲 Song.mp3" : "Shared song.mp3"));
      assert(item.size === bytes.length && upload.type === "audio/mpeg");
      assert(
        bytes.length === upload.bytes.length &&
          bytes.every((byte, i) => upload.bytes[i] === byte),
      );
      assert(
        item.createdAt === item.updatedAt && item.tags.length === 0 &&
          !item.pageId,
      );
    }
    const response = await capture(
      new Request("https://capture.test", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "content-type": "application/octet-stream",
        },
        body: mp3Bytes() as BodyInit,
      }),
    );
    assert(
      response.status === 201 &&
        state.published.at(-1)!.content === "Audio.mp3",
    );
  });
});

Deno.test("MP3 validation rejects spoofed MIME types, ID3-only files and incomplete frames", async () => {
  await withBackend(async (state) => {
    const brokenTag = mp3Bytes(true);
    brokenTag[9] = 128; // ID3 lengths are synchsafe, never ordinary uint32s.
    const wrongLayer = mp3Bytes();
    wrongLayer[1] = 0xfd;
    const wrongNextFrame = mp3Bytes();
    wrongNextFrame[418] = 0;
    for (
      const bytes of [
        new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]),
        new Uint8Array([255, 216, 255, 224, 1, 2, 3, 255, 217]),
        mp3Bytes().slice(0, 700),
        brokenTag,
        wrongLayer,
        wrongNextFrame,
      ]
    ) {
      const response = await capture(audioRequest(bytes));
      assert(
        response.status === 415,
        `Spoofed MP3 accepted: ${response.status}`,
      );
    }
    assert(
      (await capture(audioRequest(mp3Bytes(), { mime: "audio/wav" })))
        .status === 415,
    );
    assert((await capture(audioRequest(new Uint8Array()))).status === 400);
    const oversized = audioRequest();
    oversized.headers.set("Content-Length", String(MAX_AUDIO_BYTES + 1));
    assert((await capture(oversized)).status === 413);
    assert(state.uploaded.length === 0 && state.published.length === 0);
  });
});

Deno.test("plain text preserves Unicode, line breaks and whitespace in native notes", async () => {
  await withBackend(async (state) => {
    const text =
      "  My note 🗒️\n第二行\nhttps://example.com is part of this note\n ";
    assert((await capture(request({ text }))).status === 201);
    assert(
      (await capture(
        new Request("https://capture.test", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "content-type": "text/plain; charset=utf-8",
          },
          body: text,
        }),
      )).status === 201,
    );
    const form = new FormData();
    form.set("text", text);
    assert(
      (await capture(
        new Request("https://capture.test", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}` },
          body: form,
        }),
      )).status === 201,
    );
    assert(state.published.length === 3 && state.uploaded.length === 0);
    for (const [index, item] of state.published.entries()) {
      assert(
        item.type === "note" &&
          item.content === (index === 2 ? text.replace(/\n/g, "\r\n") : text) &&
          !item.imageUrl &&
          !item.pageId,
      );
    }
    assert(
      (await capture(request({ text: "https://example.com" }))).status === 201,
    );
    assert(
      state.published.at(-1)!.type === "note",
      "Explicit text unexpectedly became a link",
    );
    assert(
      (await capture(request({ text: "é".repeat(MAX_TEXT_BYTES / 2) })))
        .status === 201,
    );
  });
});

Deno.test("empty, invalid, oversized and ambiguous text never publishes", async () => {
  await withBackend(async (state) => {
    for (const text of ["", " \n\t", null, 42, {}, "contains\0null"]) {
      assert((await capture(request({ text }))).status === 400);
    }
    assert(
      (await capture(request({ text: "é".repeat(MAX_TEXT_BYTES / 2 + 1) })))
        .status === 413,
    );
    for (
      const body of [
        { url: "https://example.com", text: "note" },
        { url: "", text: "note" },
        { url: null, text: "note" },
      ]
    ) assert((await capture(request(body))).status === 400);
    const form = new FormData();
    form.set(
      "file",
      new File([mp3Bytes().buffer as ArrayBuffer], "Audio.mp3", {
        type: "audio/mpeg",
      }),
    );
    form.set("text", "note");
    assert(
      (await capture(
        new Request("https://capture.test", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}` },
          body: form,
        }),
      )).status === 400,
    );
    assert(
      (await capture(
        new Request("https://capture.test", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "content-type": "text/plain",
          },
          body: new Uint8Array([0xff, 0xfe]),
        }),
      )).status === 400,
    );
    assert(state.published.length === 0 && state.uploaded.length === 0);
  });
});

Deno.test("audio cleanup and note captures retain subscription and revocation enforcement", async () => {
  await withBackend(async (state) => {
    state.entitlement.status = "canceled";
    assert((await capture(audioRequest())).status === 403);
    assert((await capture(request({ text: "note" }))).status === 403);
    state.entitlement.status = "active";
    state.onUpload = () => {
      state.credential.revoked_at = new Date().toISOString();
    };
    assert((await capture(audioRequest())).status === 403);
    assert(state.published.length === 0 && state.removed.length === 1);
    assert(state.removed[0] === state.uploaded[0]);
  });
});

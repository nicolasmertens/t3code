import { expect, it, vi } from "vite-plus/test";

import {
  extractRevealFolderName,
  readMediaPng,
  revealMediaInDesktopFileManager,
} from "./mediaContent";

const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

it("copies a data URL image without fetching it", async () => {
  // The desktop renderer's connect-src rejects data: URLs the way fetch rejects a CORS failure.
  using fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  const src = `data:image/png;base64,${btoa(String.fromCharCode(...PNG_BYTES))}`;

  const png = await readMediaPng(src);

  expect(fetch).not.toHaveBeenCalled();
  expect(png.type).toBe("image/png");
  expect([...new Uint8Array(await png.arrayBuffer())]).toEqual(PNG_BYTES);
});

it("decodes percent-escaped bytes in a non-base64 data URL", async () => {
  const escaped = PNG_BYTES.map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
  const src = `data:image/png,${escaped}`;

  const png = await readMediaPng(src);

  expect([...new Uint8Array(await png.arrayBuffer())]).toEqual(PNG_BYTES);
});

it("accepts any case in the scheme and base64 marker, and escapes in base64", async () => {
  const base64 = btoa(String.fromCharCode(...PNG_BYTES)).replaceAll("=", "%3D");

  const png = await readMediaPng(`DATA:image/png;BASE64,${base64}`);

  expect([...new Uint8Array(await png.arrayBuffer())]).toEqual(PNG_BYTES);
});

it("ignores the URL fragment when decoding a data URL", async () => {
  const src = `data:image/png;base64,${btoa(String.fromCharCode(...PNG_BYTES))}#preview`;

  const png = await readMediaPng(src);

  expect([...new Uint8Array(await png.arrayBuffer())]).toEqual(PNG_BYTES);
});

it.each(["data:image/png;base64,%%%", "data:image/png"])(
  "reports malformed inline media: %s",
  async (src) => {
    await expect(readMediaPng(src)).rejects.toThrow("This inline media could not be decoded.");
  },
);

it("keeps remote media on the fetch path", async () => {
  const png = new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" });
  using fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(png));

  expect(await readMediaPng("https://example.com/image.png")).toEqual(png);
  expect(fetch).toHaveBeenCalledWith("https://example.com/image.png");
});

it("reads media the renderer cannot fetch through the desktop main process", async () => {
  using fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  const readMedia = vi.fn().mockResolvedValue({
    status: 200,
    mimeType: "image/png",
    data: new Uint8Array(PNG_BYTES),
  });
  vi.stubGlobal("window", { desktopBridge: { readMedia } });
  try {
    const png = await readMediaPng("https://example.com/image.png");

    expect(fetch).toHaveBeenCalledOnce();
    expect(readMedia).toHaveBeenCalledWith("https://example.com/image.png");
    expect([...new Uint8Array(await png.arrayBuffer())]).toEqual(PNG_BYTES);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("extracts the parent folder name from host paths", () => {
  expect(
    extractRevealFolderName("/home/nico/.t3/scratch/linkedin-assets/step48-linkedin-logo.png"),
  ).toBe("linkedin-assets");
  expect(extractRevealFolderName("C:\\Users\\nico\\images\\shot.png")).toBe("images");
  expect(extractRevealFolderName("logo.png")).toBeUndefined();
  expect(extractRevealFolderName(undefined)).toBeUndefined();
});

it("reveals remote and inline media via the desktop bridge", async () => {
  const revealMediaInFileManager = vi
    .fn()
    .mockResolvedValueOnce({ path: "/Users/nico/Downloads/Browne/linkedin-assets/logo.png" })
    .mockResolvedValueOnce({ path: "/Users/nico/Downloads/Browne/inline.png" });
  vi.stubGlobal("window", { desktopBridge: { revealMediaInFileManager } });
  using fetch = vi.spyOn(globalThis, "fetch");
  try {
    expect(
      await revealMediaInDesktopFileManager({
        url: "https://example.com/logo.png",
        fileName: "logo.png",
        folderName: "linkedin-assets",
        disallowHtml: true,
      }),
    ).toEqual({ path: "/Users/nico/Downloads/Browne/linkedin-assets/logo.png" });
    expect(revealMediaInFileManager).toHaveBeenNthCalledWith(1, {
      url: "https://example.com/logo.png",
      fileName: "logo.png",
      folderName: "linkedin-assets",
      disallowHtml: true,
    });

    const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...PNG_BYTES))}`;
    expect(
      await revealMediaInDesktopFileManager({
        url: dataUrl,
        fileName: "inline.png",
      }),
    ).toEqual({ path: "/Users/nico/Downloads/Browne/inline.png" });
    expect(revealMediaInFileManager).toHaveBeenNthCalledWith(2, {
      data: new Uint8Array(PNG_BYTES),
      fileName: "inline.png",
    });
    expect(fetch).not.toHaveBeenCalled();

    revealMediaInFileManager.mockResolvedValueOnce(null);
    await expect(
      revealMediaInDesktopFileManager({
        url: "https://example.com/missing.png",
        fileName: "missing.png",
      }),
    ).rejects.toThrow("Unable to reveal file");
  } finally {
    vi.unstubAllGlobals();
  }
});

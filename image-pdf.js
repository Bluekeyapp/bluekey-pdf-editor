// Image to PDF conversion. Images are decoded and embedded on this device only.
const lib = () => globalThis.PDFLib;
export const IMAGE_LIMITS = {
  fileBytes: 8 * 1024 * 1024,
  count: 200,
  totalBytes: 80 * 1024 * 1024,
};
const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
const MARGINS = { none: 0, small: 18, normal: 36 };
// PDF viewers reject pages larger than 14400 pt; big canvases fail in browsers.
const MAX_PAGE_SIDE = 14400,
  MAX_CANVAS_SIDE = 8000;

export function sniffImageType(bytes) {
  if (
    bytes.length > 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return "image/png";
  if (
    bytes.length > 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  return null;
}

// Returns the EXIF orientation (1–8) of a JPEG, or 1 when absent/unreadable.
export function jpegOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    let offset = 2;
    while (offset + 4 < view.byteLength) {
      if (view.getUint8(offset) !== 0xff) return 1;
      const marker = view.getUint8(offset + 1);
      if (marker === 0xda || marker === 0xd9) return 1;
      const length = view.getUint16(offset + 2);
      if (
        marker === 0xe1 &&
        view.getUint32(offset + 4) === 0x45786966 && // "Exif"
        view.getUint16(offset + 8) === 0
      ) {
        const tiff = offset + 10,
          little = view.getUint16(tiff) === 0x4949,
          ifd = tiff + view.getUint32(tiff + 4, little),
          entries = view.getUint16(ifd, little);
        for (let i = 0; i < entries; i++) {
          const entry = ifd + 2 + i * 12;
          if (view.getUint16(entry, little) === 0x0112) {
            const value = view.getUint16(entry + 8, little);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
        return 1;
      }
      offset += 2 + length;
    }
  } catch {}
  return 1;
}

// Page size and image placement, in PDF points, for an image of width × height pixels.
export function pageLayout(
  width,
  height,
  { pageSize = "fit", orientation = "auto", margin = "none" } = {},
) {
  const m = MARGINS[margin] ?? 0;
  if (!PAGE_SIZES[pageSize]) {
    // 96 dpi screen pixels to 72 dpi points, kept within the PDF page limit.
    const scale = Math.min(
      0.75,
      (MAX_PAGE_SIDE - 2 * m) / Math.max(width, height),
    );
    const w = width * scale,
      h = height * scale;
    return { page: [w + 2 * m, h + 2 * m], x: m, y: m, width: w, height: h };
  }
  let [pw, ph] = PAGE_SIZES[pageSize];
  if (orientation === "landscape" || (orientation === "auto" && width > height))
    [pw, ph] = [ph, pw];
  const scale = Math.min((pw - 2 * m) / width, (ph - 2 * m) / height),
    w = width * scale,
    h = height * scale;
  return {
    page: [pw, ph],
    x: (pw - w) / 2,
    y: (ph - h) / 2,
    width: w,
    height: h,
  };
}

// images: [{ bytes: Uint8Array }] containing PNG or JPEG data, one page each.
export async function imagesToPdf(images, options = {}) {
  if (!images.length) throw Error("Add at least one image.");
  const { PDFDocument } = lib();
  const doc = await PDFDocument.create();
  for (const image of images) {
    const type = sniffImageType(image.bytes);
    if (!type) throw Error("Use a PNG, JPEG, WebP or GIF image.");
    const embedded =
      type === "image/jpeg"
        ? await doc.embedJpg(image.bytes)
        : await doc.embedPng(image.bytes);
    const layout = pageLayout(embedded.width, embedded.height, options);
    doc.addPage(layout.page).drawImage(embedded, {
      x: layout.x,
      y: layout.y,
      width: layout.width,
      height: layout.height,
    });
  }
  if (options.title) doc.setTitle(options.title);
  doc.setCreator("BlueKey PDF Editor");
  doc.setProducer("pdf-lib");
  return doc.save();
}

// Browser only: returns PNG/JPEG bytes ready for imagesToPdf. PNG and upright
// JPEG files are kept byte-for-byte; rotated photos and other formats
// (WebP, GIF, BMP, AVIF…) are redrawn through a canvas.
export async function prepareImage(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()),
    type = sniffImageType(bytes);
  if (type === "image/png") return { bytes };
  if (type === "image/jpeg" && jpegOrientation(bytes) === 1) return { bytes };
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: file.type }), {
      imageOrientation: "from-image",
    });
  } catch {
    throw Error(
      `Could not read ${file.name}. Use a PNG, JPEG, WebP or GIF image.`,
    );
  }
  try {
    const scale = Math.min(
        1,
        MAX_CANVAS_SIDE / Math.max(bitmap.width, bitmap.height),
      ),
      canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas
      .getContext("2d")
      .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const output = type === "image/jpeg" ? "image/jpeg" : "image/png";
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, output, 0.92),
    );
    if (!blob)
      throw Error(
        `Could not read ${file.name}. Use a PNG, JPEG, WebP or GIF image.`,
      );
    return { bytes: new Uint8Array(await blob.arrayBuffer()) };
  } finally {
    bitmap.close?.();
  }
}

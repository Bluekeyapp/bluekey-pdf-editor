const assert = require("node:assert/strict");
const { createCanvas } = require("@napi-rs/canvas");

function image(width, height, type) {
  const canvas = createCanvas(width, height),
    context = canvas.getContext("2d");
  context.fillStyle = "#155d55";
  context.fillRect(0, 0, width, height);
  return new Uint8Array(canvas.toBuffer(type));
}
// Inserts an EXIF APP1 segment holding only an orientation tag after the SOI marker.
function withOrientation(jpeg, orientation, little = true) {
  const tiff = new DataView(new ArrayBuffer(26));
  tiff.setUint16(0, little ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, little);
  tiff.setUint32(4, 8, little);
  tiff.setUint16(8, 1, little);
  tiff.setUint16(10, 0x0112, little);
  tiff.setUint16(12, 3, little);
  tiff.setUint32(14, 1, little);
  tiff.setUint16(18, orientation, little);
  tiff.setUint32(22, 0, little);
  const payload = [
    ...Buffer.from("Exif\0\0", "binary"),
    ...new Uint8Array(tiff.buffer),
  ];
  const length = payload.length + 2;
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe1,
    length >> 8,
    length & 255,
    ...payload,
    ...jpeg.subarray(2),
  ]);
}
const close = (a, b) => assert(Math.abs(a - b) < 0.01, `${a} ≈ ${b}`);

(async () => {
  globalThis.self = globalThis;
  await import("../vendor/pdf-lib.min.js");
  const { imagesToPdf, pageLayout, jpegOrientation, sniffImageType } =
    await import("../image-pdf.js");
  const tall = image(300, 600, "image/png"),
    wide = image(800, 400, "image/jpeg");
  assert.equal(sniffImageType(tall), "image/png");
  assert.equal(sniffImageType(wide), "image/jpeg");
  assert.equal(
    sniffImageType(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])),
    null,
  );

  // A4 with automatic orientation: one page per image, in order.
  const a4 = await PDFLib.PDFDocument.load(
    await imagesToPdf([{ bytes: tall }, { bytes: wide }], {
      pageSize: "a4",
      margin: "small",
      title: "Scans",
    }),
  );
  assert.equal(a4.getPageCount(), 2);
  const [portrait, landscape] = a4.getPages().map((page) => page.getSize());
  close(portrait.width, 595.28);
  close(portrait.height, 841.89);
  close(landscape.width, 841.89);
  close(landscape.height, 595.28);
  assert.equal(a4.getTitle(), "Scans");
  assert.equal(a4.getCreator(), "BlueKey PDF Editor");

  // Letter with a forced orientation.
  const letter = await PDFLib.PDFDocument.load(
    await imagesToPdf([{ bytes: wide }], {
      pageSize: "letter",
      orientation: "portrait",
    }),
  );
  const size = letter.getPage(0).getSize();
  close(size.width, 612);
  close(size.height, 792);

  // Fit to image: 96 dpi pixels to points, plus margins on every side.
  const fit = await PDFLib.PDFDocument.load(
    await imagesToPdf([{ bytes: tall }], {
      pageSize: "fit",
      margin: "normal",
    }),
  );
  const fitSize = fit.getPage(0).getSize();
  close(fitSize.width, 225 + 72);
  close(fitSize.height, 450 + 72);

  // Images are scaled to the printable area and centered.
  const placed = pageLayout(800, 400, { pageSize: "a4", margin: "normal" });
  close(placed.width, 841.89 - 72);
  close(placed.x, 36);
  close(placed.y * 2 + placed.height, 595.28);
  const portraitOnly = pageLayout(800, 400, {
    pageSize: "a4",
    orientation: "portrait",
    margin: "none",
  });
  close(portraitOnly.width, 595.28);
  assert(portraitOnly.height < 841.89);
  const huge = pageLayout(40000, 10000, { pageSize: "fit" });
  assert(Math.max(...huge.page) <= 14400);

  // EXIF orientation, in both byte orders, and JPEGs without EXIF.
  assert.equal(jpegOrientation(wide), 1);
  assert.equal(jpegOrientation(withOrientation(wide, 6)), 6);
  assert.equal(jpegOrientation(withOrientation(wide, 8, false)), 8);
  assert.equal(jpegOrientation(withOrientation(wide, 42)), 1);
  assert.equal(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff])), 1);
  // A JPEG carrying EXIF data still embeds normally.
  const rotated = await PDFLib.PDFDocument.load(
    await imagesToPdf([{ bytes: withOrientation(wide, 1) }]),
  );
  assert.equal(rotated.getPageCount(), 1);

  await assert.rejects(imagesToPdf([]), /Add at least one image/);
  await assert.rejects(
    imagesToPdf([{ bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]) }]),
    /PNG, JPEG, WebP or GIF/,
  );
  console.log(
    "PASS: image to PDF pages in order, A4/Letter sizes, automatic and forced orientation, fit-to-image size, margins and centering, page size cap, EXIF orientation and invalid input.",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

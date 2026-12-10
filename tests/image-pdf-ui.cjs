const { chromium } = require("playwright"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  { createCanvas } = require("@napi-rs/canvas"),
  { PDFDocument } = require("pdf-lib");

function image(width, height, type) {
  const canvas = createCanvas(width, height),
    context = canvas.getContext("2d");
  context.fillStyle = "#e9f1f6";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#155d55";
  context.fillRect(0, 0, width / 2, height / 4);
  return canvas.toBuffer(type);
}
// A landscape JPEG whose EXIF orientation (6) says it is shown rotated 90°.
function rotatedJpeg() {
  const jpeg = image(800, 400, "image/jpeg"),
    tiff = Buffer.alloc(26);
  tiff.write("II", 0, "binary");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(6, 18);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]),
    header = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 4);
  return Buffer.concat([header, payload, jpeg.subarray(2)]);
}
const files = {
  tall: {
    name: "scan.png",
    mimeType: "image/png",
    buffer: image(300, 600, "image/png"),
  },
  wide: {
    name: "wide.webp",
    mimeType: "image/webp",
    buffer: image(600, 300, "image/webp"),
  },
  photo: { name: "photo.jpg", mimeType: "image/jpeg", buffer: rotatedJpeg() },
  extra: {
    name: "extra.png",
    mimeType: "image/png",
    buffer: image(50, 50, "image/png"),
  },
};

(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.BROWSER_CHANNEL
      ? { channel: process.env.BROWSER_CHANNEL }
      : {}),
  });
  const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const choose = async (selector, list) => {
    const chooser = page.waitForEvent("filechooser");
    await page.click(selector);
    await (await chooser).setFiles(list);
  };
  const names = () => page.locator(".image-pdf-file").allTextContents();
  try {
    await page.goto(process.env.TEST_BASE_URL || "http://127.0.0.1:4173");
    await page.waitForFunction(() => !!window.pdfApp);
    // French is the default interface language.
    assert.match(
      await page.locator("#nav-image-pdf").innerText(),
      /Image en PDF/,
    );
    await choose("#nav-image-pdf", [files.tall, files.wide, files.photo]);
    await page.waitForSelector("#image-pdf");
    assert.deepEqual(await names(), ["scan.png", "wide.webp", "photo.jpg"]);
    assert.equal(
      await page.locator("#image-pdf-summary").innerText(),
      "3 images · 1 page chacune",
    );
    assert.equal(
      await page.locator("#image-pdf-name").inputValue(),
      "scan.pdf",
    );
    assert.match(
      await page.locator("#image-pdf-open").innerText(),
      /Ouvrir dans l’éditeur/,
    );
    // Reorder, add one more image, then remove it again.
    await page
      .locator('.image-pdf-list li:nth-child(3) [data-move="-1"]')
      .click();
    assert.deepEqual(await names(), ["scan.png", "photo.jpg", "wide.webp"]);
    await choose("#image-pdf-add", [files.extra]);
    assert.equal((await names()).length, 4);
    await page.locator(".image-pdf-list li:nth-child(4) [data-remove]").click();
    assert.deepEqual(await names(), ["scan.png", "photo.jpg", "wide.webp"]);
    assert(
      await page
        .locator(".image-pdf-list li:first-child [data-move='-1']")
        .isDisabled(),
    );

    // Simple converter: A4, automatic orientation, small margins.
    const download = page.waitForEvent("download");
    await page.click("#image-pdf-download");
    const file = await download;
    assert.equal(file.suggestedFilename(), "scan.pdf");
    await file.saveAs("tests/image-pdf-download.pdf");
    const pdf = await PDFDocument.load(
      fs.readFileSync("tests/image-pdf-download.pdf"),
    );
    const sizes = pdf.getPages().map((p) => p.getSize());
    assert.equal(sizes.length, 3);
    assert(sizes[0].height > sizes[0].width, "tall image on a portrait page");
    // The EXIF-rotated photo is redrawn upright, so it gets a portrait page.
    assert(sizes[1].height > sizes[1].width, "rotated photo is upright");
    assert(
      sizes[2].width > sizes[2].height,
      "WebP converted onto a landscape page",
    );
    await page
      .locator("#image-pdf-status")
      .filter({ hasText: /Téléchargement lancé/ })
      .waitFor();

    // Fit to image disables orientation; the dialog fits phone widths.
    await page.selectOption("#image-pdf-size", "fit");
    assert(await page.locator("#image-pdf-orientation").isDisabled());
    await page.selectOption("#image-pdf-size", "a4");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(100);
      const dialog = await page.locator("#modal").boundingBox();
      assert(
        dialog.x >= 0 && dialog.x + dialog.width <= width + 1,
        `dialog fits at ${width}`,
      );
      assert(
        await page.evaluate(() => {
          const content = document.querySelector("#modal");
          return content.scrollWidth <= content.clientWidth + 1;
        }),
        `no dialog overflow at ${width}`,
      );
      await page.screenshot({ path: `tests/image-pdf-${width}.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Open the converted PDF in the editor as a new draft.
    await page.click("#image-pdf-open");
    await page.waitForSelector("#editor:not([hidden])");
    await page.locator("#busy").waitFor({ state: "hidden" });
    const state = await page.evaluate(() => window.pdfApp.getState());
    assert.equal(state.pages.length, 3);
    assert.equal(state.name, "scan.pdf");
    assert.equal(await page.locator("#modal").getAttribute("open"), null);
    await page.click("#back");
    await page.waitForSelector("#home:not([hidden])");
    assert.match(await page.locator("#library").innerText(), /scan\.pdf/);

    // Dropping only images on the home drop zone opens the converter.
    await page.getByRole("button", { name: "English", exact: true }).click();
    assert.match(
      await page.locator("#image-pdf-card").innerText(),
      /Convert images to PDF/,
    );
    const transfer = await page.evaluateHandle(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 20;
      const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/png"),
        ),
        data = new DataTransfer();
      data.items.add(new File([blob], "dropped.png", { type: "image/png" }));
      return data;
    });
    await page.dispatchEvent("#dropzone", "drop", { dataTransfer: transfer });
    await page.waitForSelector("#image-pdf");
    assert.deepEqual(await names(), ["dropped.png"]);
    assert.equal(
      await page.locator("#image-pdf-summary").innerText(),
      "1 image · 1 page each",
    );
    await page.locator("#image-pdf [data-close]").click();
    // Closing the dialog clears the selection.
    await choose("#image-pdf-card", [files.extra]);
    assert.deepEqual(await names(), ["extra.png"]);
    await page.locator("#image-pdf [data-close]").click();
    assert.deepEqual(errors, []);
    console.log(
      "PASS: image to PDF from sidebar, home card and drop zone; reorder/add/remove; A4 download with EXIF-rotated JPEG and WebP; open in editor as a draft; French and English labels; 390/320 px dialog.",
    );
  } catch (error) {
    await page.screenshot({
      path: "tests/image-pdf-failure.png",
      fullPage: true,
    });
    throw error;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

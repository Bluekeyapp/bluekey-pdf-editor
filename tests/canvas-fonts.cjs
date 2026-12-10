// Node canvas fixtures draw text with "Arial", which Linux CI runners do not
// install. Register the bundled, metric-compatible Liberation Sans under that
// name so rendered fixtures do not depend on system fonts.
const path = require("node:path");
const { GlobalFonts } = require("@napi-rs/canvas");
for (const style of ["Regular", "Bold"])
  GlobalFonts.registerFromPath(
    path.join(
      __dirname,
      "..",
      "vendor",
      "standard_fonts",
      `LiberationSans-${style}.ttf`,
    ),
    "Arial",
  );

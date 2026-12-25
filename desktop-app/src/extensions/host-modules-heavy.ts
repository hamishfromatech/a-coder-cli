// Heavy host modules that are only loaded when a plugin facet script needs them (for example the IDE facet's xterm
// terminal and PDF preview). Keeping them out of the core host-modules graph keeps extension tests fast and free of
// worker/canvas setup.

import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";

export { PdfJsPreview } from "../components/panels/PdfJsPreview.tsx";
export { FitAddon, Terminal, WebLinksAddon };

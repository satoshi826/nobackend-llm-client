// Every feature module. Each one registers itself with the core through extension points
// (src/components/extensions.ts, src/state/tool-registry.ts, src/state/screen/router.ts, src/state/lifecycle.ts,
// src/state/screen/media.ts, lib/chat/request.ts, lib/db/export.ts) when imported, and declares the fields it
// stores on conversations and messages itself (`declare module` on lib/db/schema.ts). The order sets the
// order of input-box buttons, settings tabs and message transforms (skills are put before attached files).
import './files';
import './media';
import './sandbox';
import './web';
import './skills';
import './usage';
import './about';

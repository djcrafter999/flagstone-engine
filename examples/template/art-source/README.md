# art-source

Art packs and source files as you got them: zips, PSDs, sheets before
import. Git ignores everything here except this file, so licensed packs
are never committed or pushed.

Import what the game uses with `npx flagstone art tileset|sprite
art-source/<file>.png --name <name>`: the result goes into `content/`,
which is committed. Add each pack to `CREDITS.md` with its license.

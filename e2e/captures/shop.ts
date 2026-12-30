import { capture } from '../../packages/cli/dist/index.js';

/** Sells to a shop by pressing the window's button, and checks what `button` says when it can't. */
export const shop = capture(async (c) => {
  const { player } = c;
  const problem = (panel: string, text: string): Promise<string> =>
    player.button(panel, text, { timeoutMs: 500 }).then(
      () => '',
      (error: unknown) => String(error),
    );
  const closed = await problem('shops:window', 'Buy');
  c.expect(closed.includes('the panel is not open'), `closed window: ${closed}`);

  await c.admin(`inventory:give ${player.name} starter:lurker_fang 5`);
  await c.admin(`shops:open ${player.name} starter:general`);
  await player.button('shops:window', 'Sell all');
  await c.waitFor(async () => (await player.panel('shops:window'))?.includes('Buy back') === true, {
    message: 'nothing was sold',
  });
  const none = await problem('shops:window', 'sell ALL');
  c.expect(none.includes("its buttons are '"), `no such button: ${none}`);
});

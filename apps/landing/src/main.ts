// The only script on the landing pages: marks JS as available, wires the Day/Night toggle, and loads the VSL player for
// animatic slots (a slot with the real MP4 is a plain <video> and loads nothing). No analytics, no third-party requests.

document.documentElement.classList.add('js');

function initDayNight(root: HTMLElement): void {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button[data-light]')];
  const shots = [...root.querySelectorAll<HTMLElement>('.daynight__shot[data-light]')];
  const set = (light: string) => {
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.light === light));
    for (const s of shots) s.hidden = s.dataset.light !== light;
  };
  for (const b of buttons) b.addEventListener('click', () => set(b.dataset.light ?? 'day'));
}

for (const el of document.querySelectorAll<HTMLElement>('[data-daynight]')) initDayNight(el);

const slots = document.querySelectorAll<HTMLElement>('.vsl--animatic');
if (slots.length > 0) {
  void import('./vsl/player.ts').then(({ mountPlayer }) => {
    const exportMode = new URLSearchParams(location.search).has('vsl-export');
    slots.forEach((slot, i) => mountPlayer(slot, { exportMode: exportMode && i === 0 }));
  });
}

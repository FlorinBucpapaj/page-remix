/**
 * Asks for the microphone once, for the extension. Side panels and offscreen
 * documents can't show the browser's permission prompt; a normal tab can, and
 * the permission then applies to the whole extension.
 */
const msg = document.getElementById('msg')!;
const allow = document.getElementById('allow') as HTMLButtonElement;

async function ask() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    msg.className = 'ok';
    msg.textContent = 'Microphone allowed. Go back and click the mic again. This tab closes by itself.';
    allow.hidden = true;
    setTimeout(() => window.close(), 2500);
  } catch (e) {
    const name = (e as DOMException)?.name;
    msg.className = 'bad';
    msg.textContent =
      name === 'NotFoundError'
        ? 'No microphone was found. Plug one in and try again.'
        : 'The microphone is blocked for Page Remix. Click the icon at the right of the address bar (or Site settings) to allow it, then try again.';
  }
}

allow.addEventListener('click', () => void ask());
void ask();

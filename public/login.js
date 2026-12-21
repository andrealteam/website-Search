const form = document.getElementById('login-form');
const field = document.getElementById('password');
const message = document.getElementById('login-error');

// Go back to where the person was, but never to another website.
function destination() {
  const next = new URL(new URLSearchParams(location.search).get('next') || '/', location.origin);
  return next.origin === location.origin && next.pathname === '/' ? next.pathname + next.search : '/';
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  message.textContent = '';
  try {
    const response = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: field.value }) });
    if (!response.ok) throw new Error((await response.json()).error);
    location.replace(destination());
  } catch (error) {
    message.textContent = error instanceof TypeError || error instanceof SyntaxError ? 'The app did not answer. Try again in a moment.' : error.message;
    button.disabled = false;
    field.select();
  }
});

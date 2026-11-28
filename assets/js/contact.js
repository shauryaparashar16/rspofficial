  // ─────────────────────────────────────────────
  // EMAILJS SETUP — fill in your 3 values below
  // ─────────────────────────────────────────────
  const EMAILJS_PUBLIC_KEY  = '_XW8U-JVgWZJDkpMe';
  const EMAILJS_SERVICE_ID  = 'service_f52rbqa';
  const EMAILJS_TEMPLATE_ID = 'template_s1hav7o';
  // ─────────────────────────────────────────────

  (function(){ if (window.emailjs) emailjs.init({ publicKey: EMAILJS_PUBLIC_KEY }); })();

  window.sendContactEmail = async function() {
    const name    = document.getElementById('contact_name').value.trim();
    const email   = document.getElementById('contact_email').value.trim();
    const phone   = document.getElementById('contact_phone').value.trim();
    const state   = document.getElementById('contact_state').value.trim();
    const message = document.getElementById('contact_message').value.trim();

    if (!name)    { window.showToast('Please enter your name', 'error'); return; }
    if (!email)   { window.showToast('Please enter your email', 'error'); return; }
    if (!message) { window.showToast('Please enter a message', 'error'); return; }

    const btn = document.getElementById('contactSendBtn');
    btn.disabled = true;
    btn.textContent = 'Sending...';

    const now = new Date();
    const timeStr = now.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

    const templateParams = {
      name:    name,
      email:   email,
      message: `${message}\n\nPhone: ${phone || 'Not provided'}\nState: ${state || 'Not provided'}`,
      time:    timeStr,
      title:   'RSP Bharat Contact Form',
      reply_to: email
    };

    try {
      await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, templateParams);
      window.showToast('Message sent successfully! We will contact you soon. 🙏', 'success');
      // Clear form
      ['contact_name','contact_email','contact_phone','contact_state','contact_message']
        .forEach(id => document.getElementById(id).value = '');
    } catch(err) {
      console.error('EmailJS error:', err);
      window.showToast('Failed to send. Please try again or contact us directly.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Message';
    }
  };

'use strict';

const projectUrl = 'https://ncexpfxsbrjzobrvvlzv.supabase.co';
const publishableKey = 'sb_publishable_-wNRogI5KL1r-hlzMgioTg_Q2YTrLy3';
const $ = id => document.getElementById(id);
const form = $('bookingForm');
const submit = form.querySelector('button[type="submit"]');
const money = amount => new Intl.NumberFormat('en-NG', {
  style: 'currency', currency: 'NGN', maximumFractionDigits: 2
}).format(amount);
const showMessage = (element, text, isError = false) => {
  element.textContent = text;
  element.className = 'status-message ' + (isError ? 'error' : 'success');
};

document.getElementById('year').textContent = new Date().getFullYear();
submit.disabled = true;

function bookingData() {
  const data = new FormData(form);
  const photo = data.has('photography');
  const video = data.has('videography');
  const coverage = photo || video;
  return {
    name: String(data.get('name') || '').trim(),
    phone: String(data.get('phone') || '').trim(),
    email: String(data.get('email') || '').trim(),
    photography: photo,
    videography: video,
    content_creation: data.has('content_creation'),
    people: coverage ? Number(data.get('people')) : 0,
    duration_minutes: coverage ? Number(data.get('hours')) * 60 : 0,
    event_date: coverage ? String(data.get('date') || '') : '',
    occasion: coverage ? String(data.get('occasion') || '').trim() : '',
    location: coverage ? String(data.get('location') || '').trim() : '',
    details: String(data.get('details') || '').trim(),
    vlog_count: Number(data.get('vlog_count')),
    youtube_count: Number(data.get('youtube_count')),
    event_video_count: Number(data.get('event_video_count'))
  };
}

function priceBooking(b) {
  const coverage = b.photography || b.videography;
  const quantities = [b.vlog_count, b.youtube_count, b.event_video_count];
  if (quantities.some(n => !Number.isInteger(n) || n < 0 || n > 100)) return null;
  if (b.content_creation && !coverage) return null;
  if (!coverage && quantities.every(n => n === 0)) return null;
  if (coverage && (!Number.isInteger(b.people) || b.people < 1 || b.people > 100 ||
      !Number.isInteger(b.duration_minutes) || b.duration_minutes < 60 ||
      b.duration_minutes > 1440 || b.duration_minutes % 15 !== 0)) return null;
  let total = b.vlog_count * 10000 + b.youtube_count * 15000 + b.event_video_count * 25000;
  if (coverage) {
    total += 15000;
    if (b.photography) total += (10000 + (b.people - 1) * 6000) * b.duration_minutes / 60;
    if (b.videography) total += (15000 + (b.people - 1) * 9000) * b.duration_minutes / 60;
    if (b.content_creation) total += 15000;
  }
  return total;
}

function updatePrice() {
  const data = bookingData();
  const coverage = data.photography || data.videography;
  $('coverageFields').hidden = !coverage;
  for (const id of ['people', 'hours', 'date', 'location']) $(id).required = coverage;
  const total = priceBooking(data);
  $('total').textContent = total === null ? 'Select valid services and quantities' : money(total);
}
form.addEventListener('input', updatePrice);
form.addEventListener('change', updatePrice);
updatePrice();

$('emailEnquiry').addEventListener('click', () => {
  if (!form.reportValidity()) return;
  const data = bookingData();
  const total = priceBooking(data);
  if (!data.name || (!data.phone && !data.email)) {
    showMessage($('bookingMessage'), 'Please enter your name and a phone number or email address.', true);
    return;
  }
  if (data.phone && (data.phone.replace(/\D/g, '').length < 7 || data.phone.replace(/\D/g, '').length > 15)) {
    showMessage($('bookingMessage'), 'Please enter a valid phone number, including the country code if possible.', true);
    return;
  }
  if (total === null) {
    showMessage($('bookingMessage'), 'Please choose a service and enter valid quantities. Content creation requires coverage.', true);
    return;
  }
  const lines = [
    'Hello ZOVA,',
    '',
    'I would like to make a booking enquiry.',
    `Name: ${data.name}`,
    `Phone / WhatsApp: ${data.phone || 'Not provided'}`,
    `Email: ${data.email || 'Not provided'}`,
    `Photography: ${data.photography ? 'Yes' : 'No'}`,
    `Videography: ${data.videography ? 'Yes' : 'No'}`,
    `Content creation: ${data.content_creation ? 'Yes' : 'No'}`,
    `Vlogs: ${data.vlog_count}`,
    `YouTube videos: ${data.youtube_count}`,
    `Event videos: ${data.event_video_count}`,
    ...(data.photography || data.videography ? [
      `People to capture: ${data.people}`,
      `Duration: ${data.duration_minutes / 60} hours`,
      `Date: ${data.event_date}`,
      `Occasion: ${data.occasion || 'Not provided'}`,
      `Location: ${data.location}`
    ] : []),
    `Details: ${data.details || 'None'}`,
    `Estimated total: ${money(total)}`,
    '',
    'Please contact me about the next steps.'
  ];
  const subject = `ZOVA booking enquiry - ${data.name}`;
  window.location.href = `mailto:thezovaedits@gmail.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\n'))}`;
  showMessage($('bookingMessage'), 'Your email app should open. Please send the email to complete your enquiry. It will not appear in the booking dashboard.');
});

if (!window.supabase) {
  showMessage($('bookingMessage'), 'The booking service could not load. Please email thezovaedits@gmail.com.', true);
  showMessage($('accountMessage'), 'Sign-in is unavailable. Please try again later.', true);
} else {
  const client = window.supabase.createClient(projectUrl, publishableKey);
  let signedInUser = null;
  let isAdmin = false;
  let authReady = false;

  function addText(parent, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function describeServices(b) {
    const items = [];
    if (b.photography) items.push('Photography');
    if (b.videography) items.push('Videography');
    if (b.content_creation) items.push('Content creation');
    if (b.vlog_count) items.push(`${b.vlog_count} vlog(s)`);
    if (b.youtube_count) items.push(`${b.youtube_count} YouTube video(s)`);
    if (b.event_video_count) items.push(`${b.event_video_count} event video(s)`);
    return items.join(', ');
  }

  function estimatedClients(bookings) {
    const groups = [];
    for (const booking of bookings) {
      const keys = new Set([
        booking.user_id && `user:${booking.user_id}`,
        booking.email && `email:${booking.email.trim().toLowerCase()}`,
        booking.phone && `phone:${booking.phone.replace(/\D/g, '')}`
      ].filter(Boolean));
      const matches = groups.filter(group => [...keys].some(key => group.has(key)));
      for (const match of matches) {
        for (const key of match) keys.add(key);
        groups.splice(groups.indexOf(match), 1);
      }
      groups.push(keys);
    }
    return groups.length;
  }

  async function loadBookings() {
    if (!signedInUser) return;
    const message = $('dashboardMessage');
    showMessage(message, 'Loading bookings…');
    const data = [];
    for (let offset = 0; ; offset += 1000) {
      const { data: page, error } = await client.from('zova_bookings').select('*')
        .order('created_at', { ascending: false }).order('id').range(offset, offset + 999);
      if (error) {
        showMessage(message, `Could not load bookings: ${error.message}`, true);
        return;
      }
      data.push(...page);
      if (page.length < 1000) break;
    }
    $('bookingsTitle').textContent = isAdmin ? 'All booking enquiries' : 'Your bookings';
    const list = $('bookingsList');
    list.replaceChildren();
    showMessage(message, isAdmin
      ? `${data.length} booking(s) · approximately ${estimatedClients(data)} client(s), matched by account, email or phone.`
      : `${data.length} booking(s).`);
    if (!data.length) addText(list, 'p', 'No bookings yet.');
    for (const booking of data) {
      const card = document.createElement('article');
      card.className = 'booking-card';
      addText(card, 'h4', `${booking.name} · ${money(booking.total_naira)}`);
      addText(card, 'p', `Services: ${describeServices(booking)}`);
      if (booking.event_date) addText(card, 'p', `Date: ${booking.event_date} · ${booking.people} person(s) · ${booking.duration_minutes / 60} hour(s)`);
      if (booking.location) addText(card, 'p', `Location: ${booking.location}`);
      if (booking.occasion) addText(card, 'p', `Occasion: ${booking.occasion}`);
      if (booking.details) addText(card, 'p', `Notes: ${booking.details}`);
      if (isAdmin) {
        addText(card, 'p', `Contact: ${[booking.phone, booking.email].filter(Boolean).join(' · ')}`);
        const label = addText(card, 'label', 'Status: ');
        const select = document.createElement('select');
        select.setAttribute('aria-label', `Status for ${booking.name}`);
        for (const status of ['Pending', 'Confirmed', 'In progress', 'Delivered', 'Cancelled']) {
          const option = document.createElement('option');
          option.value = status;
          option.textContent = status;
          option.selected = status === booking.status;
          select.appendChild(option);
        }
        select.addEventListener('change', async () => {
          select.disabled = true;
          const { error: updateError } = await client.rpc('set_zova_booking_status', { p_id: booking.id, p_status: select.value });
          select.disabled = false;
          if (updateError) {
            select.value = booking.status;
            showMessage(message, `Could not update status: ${updateError.message}`, true);
          } else {
            booking.status = select.value;
            showMessage(message, 'Booking status updated.');
          }
        });
        label.appendChild(select);
      } else {
        addText(card, 'p', `Status: ${booking.status}`);
      }
      list.appendChild(card);
    }
  }

  async function refreshSession(session) {
    signedInUser = session?.user || null;
    isAdmin = false;
    $('signedOut').hidden = !!signedInUser;
    $('signedIn').hidden = !signedInUser;
    if (signedInUser) {
      $('signedInAs').textContent = `Signed in as ${signedInUser.email}`;
      $('email').value = $('email').value || signedInUser.email || '';
      $('name').value = $('name').value || signedInUser.user_metadata?.full_name || '';
      const { data, error } = await client.rpc('is_zova_admin');
      if (error) {
        showMessage($('dashboardMessage'), `Could not check account access: ${error.message}`, true);
        return;
      }
      isAdmin = data === true;
      await loadBookings();
    } else {
      $('bookingsList').replaceChildren();
    }
  }

  client.auth.onAuthStateChange((_event, session) => {
    setTimeout(() => {
      refreshSession(session).catch(error => showMessage($('dashboardMessage'), `Could not load account: ${error.message}`, true));
    }, 0);
  });

  client.auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    signedInUser = data.session?.user || null;
    authReady = true;
    submit.disabled = false;
  }).catch(error => {
    showMessage($('bookingMessage'), `Could not initialize booking: ${error.message}`, true);
  });

  $('accountForm').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    const email = $('accountEmail').value.trim().toLowerCase();
    if (email !== 'thezovaedits@gmail.com') {
      showMessage($('accountMessage'), 'Please use the ZOVA admin email address.', true);
      return;
    }
    button.disabled = true;
    try {
      const options = { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true };
      const { error } = await client.auth.signInWithOtp({ email, options });
      if (error) throw error;
      showMessage($('accountMessage'), 'Check your email for your sign-in link. Open it on this device to continue.');
    } catch (error) {
      showMessage($('accountMessage'), `Could not send sign-in link: ${error.message}`, true);
    } finally {
      button.disabled = false;
    }
  });

  $('signOut').addEventListener('click', async () => {
    const { error } = await client.auth.signOut();
    if (error) showMessage($('dashboardMessage'), `Could not sign out: ${error.message}`, true);
  });
  $('refreshBookings').addEventListener('click', () => {
    loadBookings().catch(error => showMessage($('dashboardMessage'), `Could not load bookings: ${error.message}`, true));
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!authReady) return;
    const data = bookingData();
    if (!data.name || (!data.phone && !data.email)) {
      showMessage($('bookingMessage'), 'Please enter your name and a phone number or email address.', true);
      return;
    }
    if (data.phone && (data.phone.replace(/\D/g, '').length < 7 || data.phone.replace(/\D/g, '').length > 15)) {
      showMessage($('bookingMessage'), 'Please enter a valid phone number, including the country code if possible.', true);
      return;
    }
    if (priceBooking(data) === null) {
      showMessage($('bookingMessage'), 'Please choose a service and enter valid quantities. Content creation requires coverage.', true);
      return;
    }
    const token = new FormData(form).get('cf-turnstile-response');
    if (typeof token !== 'string' || !token) {
      showMessage($('bookingMessage'), 'Please complete the verification check before submitting.', true);
      return;
    }
    submit.disabled = true;
    try {
      const { data: result, error } = await client.functions.invoke('zova-booking', {
        body: { booking: data, token }
      });
      if (error) throw error;
      if (!result?.id) throw new Error('The server did not confirm the booking.');
      showMessage($('bookingMessage'), `Your enquiry has been received. Reference: ${result.id}. Your booking is not confirmed yet. ZOVA will contact you about your request.`);
      form.reset();
      updatePrice();
      if (signedInUser) {
        $('email').value = signedInUser.email || '';
        $('name').value = signedInUser.user_metadata?.full_name || '';
        loadBookings().catch(error => showMessage($('dashboardMessage'), `Could not load bookings: ${error.message}`, true));
      }
    } catch (error) {
      showMessage($('bookingMessage'), `Your enquiry could not be saved: ${error.message}. Please try again or email thezovaedits@gmail.com.`, true);
    } finally {
      if (window.turnstile) window.turnstile.reset();
      submit.disabled = false;
    }
  });
}

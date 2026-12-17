// Wizard choices never double as enable/disable commands. Only server state can
// establish a direct connection. Browser sign-in is confirmed by the person.
export function readGuide(saved, markets, practice) {
  const ids = markets.map(m => m.marketplace);
  const initial = practice ? [] : markets.filter(m => m.enabled).map(m => m.marketplace);
  const selected = Array.isArray(saved?.selected)
    ? [...new Set(saved.selected.filter(id => ids.includes(id)))] : initial;
  const active = selected.includes(saved?.active) ? saved.active : selected[0];
  const step = saved?.stage === 'review' ? 'review'
    : saved?.stage === 'link' && active ? 'link' : 'choose';
  return { selected, active, step };
}

export function linkStatus(m, saved, devices = []) {
  const id = m.marketplace;
  if (!m.enabled || m.status !== 'ok') return null;
  if (m.practice) return saved?.samples?.includes(id) && m.last_ok_at ? 'Sample linked' : null;
  if (m.mode === 'api') {
    if (!m.signed_in || !m.last_ok_at) return null;
    return 'Connection checked';
  }
  const device = saved?.confirmed?.[id];
  if (!device || !devices.some(d => d.id === device.id && d.created_at === device.created)) return null;
  return m.copy_only ? 'Copy and paste' : 'Sign-in confirmed by you';
}

export function methodHint(m) {
  if (m.copy_only) return 'Copy and paste';
  if (m.access === 'invite') return 'Browser or approved API';
  if (m.access === 'api') return 'Direct or browser';
  return 'Browser helper';
}

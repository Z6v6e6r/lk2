// Only campaign codes cross the checkout boundary. No URL, buyer or per-recipient identifier.
export function campaignCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^ph_20[0-9]{2}(0[1-9]|1[0-2])_[a-z]{2,20}$/.test(value)
    ? value
    : undefined;
}

export function giftMailCampaign(page: URL): string | undefined {
  if (page.origin !== 'https://padlhub.su' || page.pathname !== '/giftcard/' || page.search) return;
  const tags = new URLSearchParams(page.hash.slice(1));
  if (
    tags.size !== 4 ||
    tags.get('utm_source') !== 'unisender' ||
    tags.get('utm_medium') !== 'email' ||
    tags.get('utm_content') !== 'gift_cup'
  )
    return;
  return campaignCode(tags.get('utm_campaign'));
}

/** X's profile_image_url is the 48px "_normal" photo; this is the 400px one. */
export const largerAvatar = (u: string | null | undefined): string | null =>
  u ? u.replace(/_normal(?=\.[a-z0-9]+$|$)/i, '_400x400') : null

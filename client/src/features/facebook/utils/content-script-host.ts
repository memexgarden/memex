const FACEBOOK_HOSTNAME = "facebook.com";

export function isFacebookHost(location: Pick<Location, "hostname">): boolean {
  const { hostname } = location;
  return (
    hostname === FACEBOOK_HOSTNAME || hostname.endsWith(`.${FACEBOOK_HOSTNAME}`)
  );
}

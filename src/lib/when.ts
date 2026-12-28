/** "24.12. 09:30" in Berlin time. DHL sends some times without a zone; the browser reads those as local time, which is Berlin here. */
export const when = (iso: string) => new Date(iso).toLocaleString('de-DE', {
  timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

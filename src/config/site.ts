export const SITE = {
  name: 'Jumis Architettura',
  city: 'Milano',
  domain: 'jumisarchitettura.it',
  url: 'https://jumisarchitettura.it',
  architectName: 'Norberto Colombo',
  // Da confermare con Norberto: 'arch.' (Sez. A) oppure 'arch. iunior' (Sez. B)
  architectTitle: 'arch.',
  ordineCity: 'Milano',
  ordineNumber: '22861',
  piva: '04080930136',
  email: 'info@jumisarchitettura.it',
  serviceArea: 'Milano e hinterland',
  instagramUrl: 'https://www.instagram.com/jumis.architettura/',
  instagramHandle: '@jumis.architettura',
  // Inserire URL pagina LinkedIn quando attiva; se vuoto la riga viene nascosta
  linkedinUrl: '',
  linkedinLabel: 'Jumis Architettura',
  // Inserire URL calendario prenotazioni (es. Google Calendar Appointment Schedule); se vuoto punta a /#contatti
  bookingCalendarUrl: '',
  responseSla: '2 giorni lavorativi',
  // Frase opzionale confermata sul numero di appartamenti; se vuota mostra solo la descrizione editoriale
  projectsIntroStat: '',
  features: {
    // Abilita lo switch IT · EN nell'header quando le pagine /en/ sono pronte
    enableEnglish: false,
    // Abilita la sezione "07 · Fuori dal cantiere" in home quando tavole, testi e render sono pronti
    showFuoriDalCantiere: false,
    // Token opzionale Cloudflare Web Analytics (cookie-less)
    cloudflareAnalyticsToken: '',
  },
} as const;

export function getArchitectFullTitle(): string {
  return `${SITE.architectTitle} ${SITE.architectName}`;
}

export function getBookingHref(onHomePage = false): string {
  if (SITE.bookingCalendarUrl) {
    return SITE.bookingCalendarUrl;
  }
  return onHomePage ? '#contatti' : '/#contatti';
}

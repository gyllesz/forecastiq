export type Contributor = {
  name: string;
  role: string;
  linkedin: string;
  did: string;
};

/**
 * Read off the hackathon repo's commit history and team notes, never guessed. Gylles: 88 commits; Meenu: 8 (dashboard designs);
 * Tommy: 6 (external-factor scenarios). LinkedIn links match the ARGUS listing.
 */
export const contributors: Contributor[] = [
  {
    name: "Gylles Varga",
    role: "Led the build",
    linkedin: "https://www.linkedin.com/in/gyllesvarga/",
    did: "The forecasting engine: backtests, per-brand method selection, the FastAPI service.",
  },
  {
    name: "Tommy Tran",
    role: "External factors",
    linkedin: "https://www.linkedin.com/in/tommytran888/",
    did: "Monthly external-factor scenarios, compared with the base forecast and included in the export.",
  },
  {
    name: "Meenu Meenu",
    role: "Dashboard design, pitch",
    linkedin: "https://www.linkedin.com/in/meenu14/",
    did: "The first dashboard designs, including a finance view. The pitch script.",
  },
];

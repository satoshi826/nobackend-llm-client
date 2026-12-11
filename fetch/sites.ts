// The sites the user chose not to be asked about (for one mode): an address there is fetched without a question.

/** A remembered entry that stands for every site */
export const ALL_SITES = '*';

/** Whether `host` is a site the user chose not to be asked about: listed, or every site is */
export const remembers = (remembered: readonly string[], host: string) => remembered.includes(host) || remembered.includes(ALL_SITES);

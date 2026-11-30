// Choosing files after asking to add them: the request may open Connect,
// and a browser opens a file picker only while the click's user activation
// lasts, which an answer given in Connect usually outlives.

/** Whether the page still holds the user's activation (true where browsers cannot say). */
export function hasUserActivation(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return activation ? activation.isActive : true;
}

/** "Stet" is the proofreader's note for "let it stand", marked with a row of dots under the words to keep. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path fill="#1f5fd0" d="M14 4h26l14 14v36a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V10a6 6 0 0 1 6-6Z" />
      <path fill="#9dbdf2" d="M40 4l14 14H44a4 4 0 0 1-4-4Z" />
      <rect x="17" y="28" width="28" height="8" rx="1.5" fill="#fff" />
      <g fill="#fff"><circle cx="19.5" cy="45.5" r="2.9" /><circle cx="31" cy="45.5" r="2.9" /><circle cx="42.5" cy="45.5" r="2.9" /></g>
    </svg>
  )
}
export function Wordmark() {
  return <span className="wordmark"><Mark size={30} /><span>Stet</span></span>
}

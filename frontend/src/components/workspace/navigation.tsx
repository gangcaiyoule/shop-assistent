import wordmark from '@/assets/lantern-wordmark-sidebar.png'

/**
 * The wordmark is a raster asset sized for its largest on-screen use, so the
 * script keeps its edges instead of being resampled by the compositor.
 */
export function Brand() {
  return <div className="shop-brand">
    <img className="shop-wordmark" src={wordmark} alt="Lantern" width={86} height={32} />
  </div>
}

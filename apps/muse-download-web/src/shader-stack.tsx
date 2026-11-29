/**
 * The animated shader stack, split into its own chunk so the page paints before WebGPU starts.
 *
 * Layer parameters follow the reference the owner gave. Telemetry is off: this page must not report the deployment
 * domain, browser or device to a third party.
 */
import { ChromaFlow, FilmGrain, FlutedGlass, Shader, Swirl } from 'shaders/react'

/**
 * The four layers over the hero.
 * @param props.onUnavailable Called once when this browser or GPU cannot run the stack.
 * @returns The shader canvas.
 */
export default function ShaderStack({ onUnavailable }: { onUnavailable: () => void }): React.JSX.Element {
  return (
    <Shader className="h-full w-full" disableTelemetry onUnavailable={onUnavailable}>
      <Swirl colorA="#ffffff" colorB="#f0f0f0" detail={1.7} />
      <ChromaFlow baseColor="#ffffff" downColor="#ff5f03" leftColor="#ff5f03" rightColor="#ff5f03" upColor="#ff5f03" momentum={13} radius={3.5} />
      <FlutedGlass aberration={0.61} angle={31} frequency={8} highlight={0.12} highlightSoftness={0} lightAngle={-90} refraction={4} shape="rounded" softness={1} speed={0.15} />
      <FilmGrain strength={0.05} />
    </Shader>
  )
}

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsSwitchRow, Switch } from '@deepseek-ai/dsh-client-ui-primitives'

afterEach(cleanup)

describe('Switch', () => {
  it('exposes its state and its caller-owned name to assistive technology', () => {
    render(<Switch checked label="Subagent model selection" onChange={() => {}} />)
    const control = screen.getByRole('switch', { name: 'Subagent model selection' })
    expect(control.getAttribute('aria-checked')).toBe('true')
  })

  it('reports the state the click asks for, not the state it has', () => {
    const onChange = vi.fn()
    const { rerender } = render(<Switch checked={false} label="Toggle" onChange={onChange} />)
    fireEvent.click(screen.getByRole('switch'))
    expect(onChange).toHaveBeenCalledWith(true)

    onChange.mockClear()
    rerender(<Switch checked label="Toggle" onChange={onChange} />)
    fireEvent.click(screen.getByRole('switch'))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('stays silent while disabled', () => {
    const onChange = vi.fn()
    render(<Switch checked={false} disabled label="Toggle" onChange={onChange} />)
    const control = screen.getByRole('switch')
    expect((control as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(control)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('carries a lock reason as the hover title when the owner names one', () => {
    render(<Switch checked={false} disabled label="Toggle" title="Managed by policy" onChange={() => {}} />)
    expect(screen.getByRole('switch').getAttribute('title')).toBe('Managed by policy')
  })

  it('never submits a surrounding form', () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => { event.preventDefault() })
    render(<form onSubmit={onSubmit}><Switch checked={false} label="Toggle" onChange={() => {}} /></form>)
    fireEvent.click(screen.getByRole('switch'))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('keeps a caller class alongside its own so a render site can place it', () => {
    render(<Switch checked={false} className="placed" label="Toggle" onChange={() => {}} />)
    const control = screen.getByRole('switch')
    expect(control.classList.contains('placed')).toBe(true)
    expect(control.classList.length).toBeGreaterThan(1)
  })
})

it('shares the preference label and leaves mutation state and errors with the caller', () => {
  const onChange = vi.fn()
  const props = { label: 'Preference', description: 'Explanation', onChange, checked: false }
  const { rerender } = render(<SettingsSwitchRow {...props} disabled={false} />)
  expect(screen.getByText('Preference')).toBeDefined()
  expect(screen.getByText('Explanation')).toBeDefined()
  const control = screen.getByRole('switch', { name: 'Preference' })
  fireEvent.click(control)
  expect(onChange).toHaveBeenCalledExactlyOnceWith(true)
  expect(control.getAttribute('aria-checked')).toBe('false')
  rerender(<SettingsSwitchRow {...props} disabled error="Save failed" />)
  fireEvent.click(control)
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alert').textContent).toBe('Save failed')
  rerender(<SettingsSwitchRow {...props} disabled={false} checked />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(control.getAttribute('aria-checked')).toBe('true')
})

import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ComponentProps,
} from 'react'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

const buttonVariants = {
  // Forced colors replace the background and show the transparent border.
  primary:
    'border-transparent bg-primary text-primary-foreground hover:bg-primary-hover',
  outline: 'border-border bg-card text-foreground hover:bg-muted',
}

export function buttonClasses(
  variant: keyof typeof buttonVariants = 'primary',
) {
  return clsx(
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-4 py-2',
    'text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60',
    buttonVariants[variant],
  )
}

type ButtonProps = ComponentProps<'button'> & {
  variant?: keyof typeof buttonVariants
}

export function Button({
  className,
  variant,
  type = 'button',
  disabled = false,
  ref,
  ...props
}: ButtonProps) {
  const button = useRef<HTMLButtonElement>(null)
  const wasFocused = useRef(false)
  useImperativeHandle(ref, () => button.current!, [])

  // Browsers drop focus from a disabled button, so return it once the button is usable again.
  useLayoutEffect(() => {
    if (disabled) {
      wasFocused.current = document.activeElement === button.current
    } else if (wasFocused.current) {
      wasFocused.current = false
      if (document.activeElement === document.body)
        button.current?.focus({ preventScroll: true })
    }
  }, [disabled])

  return (
    <button
      ref={button}
      disabled={disabled}
      type={type}
      className={twMerge(buttonClasses(variant), className)}
      {...props}
    />
  )
}

// Reaching the first or last page disables the pressed button, so focus moves to the other one.
export function PageControls(props: ComponentProps<'nav'>) {
  const nav = useRef<HTMLElement>(null)
  const pressed = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const button = pressed.current
    if (!button?.matches(':disabled')) return
    const active = document.activeElement
    if (active !== button && active !== document.body) return
    nav.current
      ?.querySelector<HTMLButtonElement>('button:enabled')
      ?.focus({ preventScroll: true })
  })
  return (
    <nav
      ref={nav}
      onFocus={(event) => {
        pressed.current = event.target
      }}
      onBlur={(event) => {
        if (event.relatedTarget) pressed.current = null
      }}
      {...props}
    />
  )
}

export function Card({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={twMerge(
        'rounded-xl border border-border bg-card text-foreground',
        className,
      )}
      {...props}
    />
  )
}

const badgeVariants = {
  neutral: 'bg-muted text-muted-foreground',
  success: 'bg-success-subtle text-success',
  error: 'bg-error-subtle text-error',
}

type BadgeProps = ComponentProps<'span'> & {
  variant?: keyof typeof badgeVariants
}

export function Badge({
  className,
  variant = 'neutral',
  ...props
}: BadgeProps) {
  return (
    <span
      className={twMerge(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold',
        badgeVariants[variant],
        className,
      )}
      {...props}
    />
  )
}

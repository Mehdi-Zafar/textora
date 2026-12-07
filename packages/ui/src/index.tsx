import type { ComponentProps } from 'react'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

const buttonVariants = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary-hover',
  outline: 'border border-border bg-card text-foreground hover:bg-muted',
}

export function buttonClasses(
  variant: keyof typeof buttonVariants = 'primary',
) {
  return clsx(
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2',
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
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={twMerge(buttonClasses(variant), className)}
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

import { CheckIcon } from './Icons';

interface MdSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  title?: string;
}

export function MdSwitch({ checked, onChange, label, disabled = false, title }: MdSwitchProps) {
  return (
    <label className={`md-switch-label ${disabled ? 'disabled' : ''}`} title={title}>
      <span className="md-switch">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="md-switch-track">
          <span className="md-switch-thumb">{checked ? <CheckIcon size={14} /> : null}</span>
        </span>
      </span>
      <span>{label}</span>
    </label>
  );
}

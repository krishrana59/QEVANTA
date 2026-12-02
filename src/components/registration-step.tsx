const labels = ["Verify your email", "Enter the code", "Business details"];

export function RegistrationStep({ step }: { step: 1 | 2 | 3 }) {
  return (
    <div className="registration-progress">
      <div className="registration-progress-bars" aria-hidden="true">
        {labels.map((label, index) => <span key={label} data-complete={index < step} />)}
      </div>
      <p role="status">Step {step} of 3 · {labels[step - 1]}</p>
    </div>
  );
}

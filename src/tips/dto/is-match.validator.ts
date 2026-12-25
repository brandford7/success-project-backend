import { registerDecorator, type ValidationOptions } from 'class-validator';
import { matchProblem } from '../markets';

/** "Home vs Away" with two named, different teams (any separator v / vs / x / -). */
export function IsMatchString(options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isMatchString',
      target: object.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && matchProblem(value) === null,
        defaultMessage: (args) =>
          (typeof args?.value === 'string' && matchProblem(args.value)) ||
          'Match must be "Home vs Away" with both teams named',
      },
    });
}

module.exports = function makeCounter(initial) {
  let value = initial;
  return {
    step: 2,
    next(increment = this.step) {
      const previous = value;
      value += increment;
      return () => [previous, value];
    },
  };
};

const counter = module.exports(1);
const first = counter.next?.();
const second = counter.next(4);
console.log(JSON.stringify([first(), second()]));

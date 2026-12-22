import { useCallback, useRef, useState } from 'react';

/**
 * Trava de envio de formulário que vale NO MESMO INSTANTE.
 *
 * Antes cada formulário usava só `useState(isSubmitting)`: o valor novo só
 * existe no render seguinte, então dois cliques (ou Enter + clique) no mesmo
 * instante passavam os dois — e alguns formulários liberavam a trava antes de a
 * operação terminar (clique duplo = série fixa criada duas vezes) ou nunca a
 * liberavam num erro de validação (botão preso em "Adicionando...").
 *
 * - `run(fn)`: executa `fn` se não houver envio em andamento; senão ignora.
 *   A trava é liberada SEMPRE ao final (sucesso, erro ou retorno antecipado).
 * - `isSubmitting`: para desabilitar o botão e mostrar "Salvando...".
 */
export function useSubmitGuard() {
  const lockRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const run = useCallback(async <T,>(fn: () => Promise<T> | T): Promise<T | undefined> => {
    if (lockRef.current) {return undefined;}
    lockRef.current = true;
    setIsSubmitting(true);
    try {
      return await fn();
    } finally {
      lockRef.current = false;
      setIsSubmitting(false);
    }
  }, []);

  return { isSubmitting, run };
}

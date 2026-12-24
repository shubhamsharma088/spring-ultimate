import { describe, expect, it } from 'vitest';
import { parseKotlinFile } from '../src/index/kotlinParser';
import { mockUri } from './helpers';

describe('parseKotlinFile', () => {
  it('extracts Kotlin @RestController, primary constructor DI, endpoints, and @Value', () => {
    const code = `
package com.example.kt

import org.springframework.web.bind.annotation.*
import org.springframework.beans.factory.annotation.Value

@RestController
@RequestMapping("/api/books")
class BookController(
    private val bookService: BookService,
    @Value("\${books.page-size:20}") private val pageSize: Int
) {
    @GetMapping("/{isbn}")
    fun getBook(@PathVariable isbn: String): BookDto = bookService.find(isbn)

    @DeleteMapping("/{isbn}")
    fun deleteBook(@PathVariable isbn: String) = bookService.delete(isbn)
}
`;
    const parsed = parseKotlinFile(mockUri('/workspace/src/main/kotlin/com/example/kt/BookController.kt'), code);

    expect(parsed.beans).toContainEqual(
      expect.objectContaining({
        typeName: 'BookController',
        stereotype: 'RestController',
      })
    );
    expect(parsed.injections).toContainEqual(
      expect.objectContaining({
        targetType: 'BookService',
      })
    );
    expect(parsed.endpoints.map((e) => `${e.httpMethod} ${e.path}`)).toEqual([
      'GET /api/books/{isbn}',
      'DELETE /api/books/{isbn}',
    ]);
    expect(parsed.propertyUsages).toContainEqual(
      expect.objectContaining({
        key: 'books.page-size',
        defaultValue: '20',
      })
    );
  });
});

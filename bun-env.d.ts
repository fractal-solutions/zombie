declare module "*.css" {}

declare module "*.html" {
  const content: any;
  export default content;
}
